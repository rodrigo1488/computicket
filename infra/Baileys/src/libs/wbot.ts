import * as Sentry from "@sentry/node";
import type { WASocket } from "baileys";

import Whatsapp from "../models/Whatsapp";
import { logger } from "../utils/logger";
import pino from "pino";
import authState from "../helpers/authState";
import { Boom } from "@hapi/boom";
import AppError from "../errors/AppError";
import { getIO } from "./socket";
import { Store } from "./store";
import { StartWhatsAppSession } from "../services/WbotServices/StartWhatsAppSession";
import DeleteBaileysService from "../services/BaileysServices/DeleteBaileysService";
import CloseTicketsByWhatsAppIdService from "../services/TicketServices/CloseTicketsByWhatsAppIdService";
import NodeCache from 'node-cache';
import { loadBaileys } from "./baileysModule";
import { invalidateWaVersionCache, resolveWaVersion } from "./waVersion";

// Usar pino diretamente ao invés de path interno do Baileys (compatível com Baileys 7.x)
const loggerBaileys = pino({ 
  level: "error",
  transport: process.env.NODE_ENV === "development" ? {
    target: "pino-pretty",
    options: { colorize: true }
  } : undefined
});

type Session = WASocket & {
  id?: number;
  store?: Store;
};

const sessions: Session[] = [];

const retriesQrCodeMap = new Map<number, number>();

// Mapa para rastrear sessões em processo de inicialização
const initializingSessions = new Map<number, boolean>();

// Mapa para contagem de reconexões por sessão (backoff exponencial)
const reconnectAttemptsMap = new Map<number, number>();

// Timers de reconexão pendentes por sessão (cancelados ao remover/reiniciar)
const reconnectTimers = new Map<number, NodeJS.Timeout>();

const clearReconnectTimer = (whatsappId: number): void => {
  const timer = reconnectTimers.get(whatsappId);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(whatsappId);
  }
};

export const scheduleReconnect = (activeWhatsapp: Whatsapp, delayMs: number): void => {
  const { id } = activeWhatsapp;
  clearReconnectTimer(id);
  if (activeWhatsapp.type === "instagram" || activeWhatsapp.provider === "gupshup") {
    return;
  }
  const timer = setTimeout(() => {
    reconnectTimers.delete(id);
    if (!initializingSessions.get(id)) {
      void StartWhatsAppSession(activeWhatsapp, activeWhatsapp.companyId).catch(err => {
        logger.error({
          msg: "wbot: erro ao reconectar sessão agendada",
          whatsappId: id,
          error: err
        });
      });
    }
  }, delayMs);
  reconnectTimers.set(id, timer);
};

export const getWbot = (whatsappId: number): Session => {
  const sessionIndex = sessions.findIndex(s => s.id === whatsappId);

  if (sessionIndex === -1) {
    throw new AppError("ERR_WAPP_NOT_INITIALIZED");
  }
  return sessions[sessionIndex];
};

export const removeWbot = async (
  whatsappId: number,
  isLogout = true
): Promise<void> => {
  try {
    clearReconnectTimer(whatsappId);
    initializingSessions.delete(whatsappId);
    retriesQrCodeMap.delete(whatsappId);

    const sessionIndex = sessions.findIndex(s => s.id === whatsappId);
    if (sessionIndex !== -1) {
      const session = sessions[sessionIndex];
      sessions.splice(sessionIndex, 1);

      // Limpar flag, monitor e listeners para evitar eventos de sockets antigos
      if (session) {
        (session as any).__listenersRegistered = false;
        try {
          (session as any).__cleanupMonitor?.();
        } catch {
          // ignore
        }
        try {
          session.ev?.removeAllListeners("connection.update");
          session.ev?.removeAllListeners("creds.update");
          session.ev?.removeAllListeners("messages.upsert");
          session.ev?.removeAllListeners("messages.update");
          session.ev?.removeAllListeners("lid-mapping.update");
        } catch {
          // ignore
        }

        if (isLogout) {
          try {
            await session.logout();
          } catch {
            // ignore
          }
        }
        try {
          session.ws?.close();
        } catch {
          // ignore
        }
      }
    }
  } catch (err) {
    logger.error(err);
  }
};

export const initWASocket = async (
  whatsapp: Whatsapp,
  onSocketCreated?: (wbot: Session) => void
): Promise<Session> => {
  return new Promise((resolve, reject) => {
    (async () => {
        const io = getIO();

        const whatsappUpdate = await Whatsapp.findOne({
          where: { id: whatsapp.id }
        });

        if (!whatsappUpdate) {
          reject(new AppError("ERR_WAPP_NOT_FOUND"));
          return;
        }

        const activeWhatsapp = whatsappUpdate;
        const { id, name, provider } = activeWhatsapp;
        clearReconnectTimer(id);

        // Verificar se já existe uma sessão ativa
        const existingSession = sessions.find(s => s.id === id);
        if (existingSession) {
          logger.info(`Sessão ${name} já existe. Retornando sessão existente.`);
          resolve(existingSession as Session);
          return;
        }

        // Verificar se já está em processo de inicialização
        if (initializingSessions.get(id)) {
          logger.warn(`Sessão ${name} já está em processo de inicialização. Aguardando...`);
          // Aguardar até 10 segundos para a inicialização completar
          let attempts = 0;
          while (initializingSessions.get(id) && attempts < 20) {
            await new Promise(resolve => setTimeout(resolve, 500));
            const session = sessions.find(s => s.id === id);
            if (session) {
              resolve(session as Session);
              return;
            }
            attempts++;
          }
          logger.warn(`Timeout aguardando inicialização da sessão ${name}.`);
        }

        // Marcar como em inicialização
        initializingSessions.set(id, true);

        const {
          default: makeWASocket,
          Browsers,
          DisconnectReason,
          makeCacheableSignalKeyStore,
          isJidBroadcast
        } = await loadBaileys();

        const { version, isLatest, source } = await resolveWaVersion();
        const isLegacy = provider === "stable" ? true : false;

        logger.info(`using WA v${version.join(".")}, isLatest: ${isLatest}, source: ${source}`);
        logger.info(`isLegacy: ${isLegacy}`);
        logger.info(`Starting session ${name}`);
        let retriesQrCode = 0;
        let hasOpenedOrEmittedQr = false;

        let wsocket: Session = null;
        // const store = makeInMemoryStore({
        //   logger: loggerBaileys
        // });

        // Usa sempre o registro mais recente vindo do banco para evitar auth stale.
        const { state, saveState } = await authState(activeWhatsapp);

        const msgRetryCounterCache = new NodeCache();

        wsocket = makeWASocket({
          logger: loggerBaileys,
          printQRInTerminal: false,
          browser: Browsers.appropriate("Desktop"),
          auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger),
          },
          version,
          connectTimeoutMs: 30000,
          defaultQueryTimeoutMs: 60000,
          retryRequestDelayMs: 250, // espera entre tentativas de reenvio de mensagens falhas
          keepAliveIntervalMs: 1000 * 30, // 30s — heartbeat mais frequente para evitar desconexões
          msgRetryCounterCache,
          shouldIgnoreJid: jid => isJidBroadcast(jid),
        });
        wsocket.id = activeWhatsapp.id;
        // Registra listeners ANTES do evento connection="open" para não perder
        // mensagens offline entregues imediatamente na abertura do socket.
        if (onSocketCreated) {
          onSocketCreated(wsocket);
        }

        // wsocket = makeWASocket({
        //   version,
        //   logger: loggerBaileys,
        //   printQRInTerminal: false,
        //   auth: state as AuthenticationState,
        //   generateHighQualityLinkPreview: false,
        //   shouldIgnoreJid: jid => isJidBroadcast(jid),
        //   browser: ["Chat", "Chrome", "10.15.7"],
        //   patchMessageBeforeSending: (message) => {
        //     const requiresPatch = !!(
        //       message.buttonsMessage ||
        //       // || message.templateMessage
        //       message.listMessage
        //     );
        //     if (requiresPatch) {
        //       message = {
        //         viewOnceMessage: {
        //           message: {
        //             messageContextInfo: {
        //               deviceListMetadataVersion: 2,
        //               deviceListMetadata: {},
        //             },
        //             ...message,
        //           },
        //         },
        //       };
        //     }

        //     return message;
        //   },
        // })

        // Rastrear tempo de conexão para detectar travamentos em "connecting"
        let connectionStartTime: number | null = null;
        const CONNECTION_TIMEOUT_MS = 1000 * 60 * 5; // 5 minutos máximo para conectar

        wsocket.ev.on(
          "connection.update",
          async ({ connection, lastDisconnect, qr }) => {
            logger.info(
              `Socket  ${name} Connection Update ${connection || ""} ${lastDisconnect || ""
              }`
            );

            // Detectar conexões travadas em "connecting"
            if (connection === "connecting") {
              if (connectionStartTime === null) {
                connectionStartTime = Date.now();
              } else {
                const timeConnecting = Date.now() - connectionStartTime;
                if (timeConnecting > CONNECTION_TIMEOUT_MS) {
                  logger.warn({
                    msg: "wbot: Conexão travada em 'connecting' por muito tempo. Forçando reconexão.",
                    whatsappId: id,
                    whatsappName: name,
                    companyId: activeWhatsapp.companyId,
                    timeConnectingMs: timeConnecting
                  });
                  connectionStartTime = null;
                  try {
                    await activeWhatsapp.update({ status: "TIMEOUT" });
                    io.to(`company-${activeWhatsapp.companyId}-mainchannel`).emit(
                      `company-${activeWhatsapp.companyId}-whatsappSession`,
                      {
                        action: "update",
                        session: activeWhatsapp
                      }
                    );
                  } catch (timeoutStatusError) {
                    logger.error({
                      msg: "Erro ao marcar TIMEOUT após connecting travado",
                      whatsappId: id,
                      error: timeoutStatusError
                    });
                  }
                  await removeWbot(id, false);
                  scheduleReconnect(activeWhatsapp, 5000);
                  return;
                }
              }
            } else if (connection === "open") {
              connectionStartTime = null; // Reset ao conectar com sucesso
            }

            if (connection === "close") {
              connectionStartTime = null; // Reset ao fechar
              // Limpar flag de inicialização e listeners do socket encerrado
              initializingSessions.delete(id);
              try {
                wsocket?.ev?.removeAllListeners("connection.update");
                wsocket?.ev?.removeAllListeners("creds.update");
              } catch {
                // ignore
              }

              const disconnectError = lastDisconnect?.error as Boom | undefined;
              const disconnectStatusCode = disconnectError?.output?.statusCode;
              const disconnectErrorMessage =
                disconnectError?.message ??
                (disconnectError?.data ? JSON.stringify(disconnectError.data) : "unknown");

              // Se o WhatsApp rejeitou a revisão do cliente (405) ou fechou antes
              // mesmo de emitir QR/abrir, invalida o cache da versão para buscar
              // a revisão ativa do WhatsApp Web na próxima tentativa.
              if (disconnectStatusCode === 405 || !hasOpenedOrEmittedQr) {
                invalidateWaVersionCache();
                logger.warn({
                  msg: "wbot: cache de versão do WhatsApp Web invalidado após fechamento antes de abrir/QR.",
                  whatsappId: id,
                  whatsappName: name,
                  disconnectCode: disconnectStatusCode ?? "unknown",
                  disconnectErrorMessage,
                  usedVersion: version.join(".")
                });
              }

              // Incrementar contador de reconexões para backoff exponencial
              const currentAttempts = reconnectAttemptsMap.get(id) ?? 0;

              if (disconnectStatusCode === 403) {
                // Conta banida/proibida — limpar sessão, NÃO reconectar (evita loop)
                reconnectAttemptsMap.delete(id);
                logger.warn({
                  msg: `Whatsapp desconectado com 403 (proibido/banido). Limpando sessão sem reconectar.`,
                  whatsappId: id,
                  whatsappName: name,
                  companyId: activeWhatsapp.companyId,
                  disconnectCode: 403,
                  disconnectErrorMessage,
                  disconnectErrorData: disconnectError?.data ?? null
                });
                try {
                  await activeWhatsapp.update({ status: "PENDING", session: "" });
                  await DeleteBaileysService(activeWhatsapp.id);
                  io.to(`company-${activeWhatsapp.companyId}-mainchannel`).emit(`company-${activeWhatsapp.companyId}-whatsappSession`, {
                    action: "update",
                    session: activeWhatsapp
                  });
                } catch (cleanupError) {
                  logger.error({
                    msg: "Erro ao limpar sessão após 403",
                    whatsappId: id,
                    companyId: activeWhatsapp.companyId,
                    disconnectErrorMessage,
                    error: cleanupError
                  });
                }
                await removeWbot(id, false);
              } else if (disconnectStatusCode !== DisconnectReason.loggedOut) {
                // Desconexão por rede/timeout/erro transitório — avisar UI e reconectar com backoff
                const nextAttempt = currentAttempts + 1;
                reconnectAttemptsMap.set(id, nextAttempt);
                // Backoff: min(2^n * 1000, 60000) ms → 2s, 4s, 8s, 16s, 32s, 60s (máx)
                const delay = Math.min(Math.pow(2, nextAttempt) * 1000, 60000);
                logger.warn({
                  msg: `Whatsapp desconectado. Reconectando com backoff.`,
                  whatsappId: id,
                  whatsappName: name,
                  companyId: activeWhatsapp.companyId,
                  disconnectCode: disconnectStatusCode ?? "unknown",
                  disconnectErrorMessage,
                  disconnectErrorData: disconnectError?.data ?? null,
                  reconnectAttempt: nextAttempt,
                  delayMs: delay
                });
                try {
                  await activeWhatsapp.update({ status: "TIMEOUT" });
                  io.to(`company-${activeWhatsapp.companyId}-mainchannel`).emit(
                    `company-${activeWhatsapp.companyId}-whatsappSession`,
                    {
                      action: "update",
                      session: activeWhatsapp
                    }
                  );
                } catch (timeoutStatusError) {
                  logger.error({
                    msg: "Erro ao marcar TIMEOUT após desconexão transitória",
                    whatsappId: id,
                    error: timeoutStatusError
                  });
                }
                await removeWbot(id, false);
                scheduleReconnect(activeWhatsapp, delay);
              } else {
                // loggedOut (401) — deslogado pelo WhatsApp, limpar sessão e aguardar novo QR
                reconnectAttemptsMap.delete(id);
                logger.warn({
                  msg: `Whatsapp desconectado por logout (401). Limpando sessão e aguardando novo QR.`,
                  whatsappId: id,
                  whatsappName: name,
                  companyId: activeWhatsapp.companyId,
                  disconnectCode: DisconnectReason.loggedOut
                });
                try {
                  await activeWhatsapp.update({ status: "PENDING", session: "" });
                  await DeleteBaileysService(activeWhatsapp.id);
                  io.to(`company-${activeWhatsapp.companyId}-mainchannel`).emit(`company-${activeWhatsapp.companyId}-whatsappSession`, {
                    action: "update",
                    session: activeWhatsapp
                  });
                } catch (cleanupError) {
                  logger.error({
                    msg: "Erro ao limpar sessão após 401",
                    whatsappId: id,
                    error: cleanupError
                  });
                }
                await removeWbot(id, false);
                scheduleReconnect(activeWhatsapp, 2000);
              }
            }

            if (connection === "open") {
              hasOpenedOrEmittedQr = true;
              clearReconnectTimer(id);
              retriesQrCodeMap.delete(id);
              // Reconectou com sucesso — zerar contador de tentativas
              reconnectAttemptsMap.delete(id);
              await activeWhatsapp.update({
                status: "CONNECTED",
                qrcode: "",
                retries: 0
              });

              io.to(`company-${activeWhatsapp.companyId}-mainchannel`).emit(`company-${activeWhatsapp.companyId}-whatsappSession`, {
                action: "update",
                session: activeWhatsapp
              });

              const sessionIndex = sessions.findIndex(
                s => s.id === activeWhatsapp.id
              );
              if (sessionIndex === -1) {
                wsocket.id = activeWhatsapp.id;
                sessions.push(wsocket);
              }

              // Remover do mapa de inicialização
              initializingSessions.delete(id);
              
              resolve(wsocket);
            }

            if (qr !== undefined) {
              hasOpenedOrEmittedQr = true;
              if (retriesQrCodeMap.get(id) && retriesQrCodeMap.get(id) >= 3) {
                await whatsappUpdate.update({
                  status: "DISCONNECTED",
                  qrcode: ""
                });
                await CloseTicketsByWhatsAppIdService(whatsappUpdate.id);
                await DeleteBaileysService(whatsappUpdate.id);
                io.to(`company-${whatsapp.companyId}-mainchannel`).emit(
                  `company-${whatsapp.companyId}-whatsappSession`,
                  {
                    action: "update",
                    session: whatsappUpdate
                  }
                );
                await removeWbot(id, false);
                wsocket = null;
              } else {
                logger.info(`Session QRCode Generate ${name}`);
                retriesQrCodeMap.set(id, (retriesQrCode += 1));

                await activeWhatsapp.update({
                  qrcode: qr,
                  status: "qrcode",
                  retries: 0
                });
                const sessionIndex = sessions.findIndex(
                  s => s.id === activeWhatsapp.id
                );

                if (sessionIndex === -1) {
                  wsocket.id = activeWhatsapp.id;
                  sessions.push(wsocket);
                }

                io.to(`company-${activeWhatsapp.companyId}-mainchannel`).emit(`company-${activeWhatsapp.companyId}-whatsappSession`, {
                  action: "update",
                  session: activeWhatsapp
                });
              }
            }
          }
        );
        wsocket.ev.on("creds.update", saveState);

        //store.bind(wsocket.ev);
      })().catch(error => {
        // Limpar flag de inicialização em caso de erro
        if (whatsapp?.id) {
          initializingSessions.delete(whatsapp.id);
        }
        Sentry.captureException(error);
        logger.error({
          msg: "initWASocket: erro ao inicializar sessão WhatsApp",
          whatsappId: whatsapp?.id,
          error
        });
        reject(error);
      });
  });
};
