import path, { join } from "path";
import { promisify } from "util";
import { writeFile } from "fs";
import { readFile, stat } from "fs/promises";
import * as Sentry from "@sentry/node";
import { isNil, head } from "lodash";
import { Op } from "sequelize";
import { extension as mimeExtension } from "mime-types";

import type { MessageUpsertType, proto, WAMessage, WAMessageUpdate, WASocket } from "baileys";
import { baileys } from "../../libs/baileysModule";

// Runtime via import() dinâmico (Baileys 7 ESM-only; backend é CJS)
const downloadMediaMessage = (...args: any[]) =>
  (baileys as any).downloadMediaMessage(...args);
const extractMessageContent = (...args: any[]) =>
  (baileys as any).extractMessageContent(...args);
const getContentType = (...args: any[]) =>
  (baileys as any).getContentType(...args);
const jidNormalizedUser = (...args: any[]) =>
  (baileys as any).jidNormalizedUser(...args);
const isPnUser = (...args: any[]) => (baileys as any).isPnUser(...args);
const WAMessageStubType = new Proxy(
  {},
  {
    get(_t, prop) {
      return (baileys as any).WAMessageStubType[prop];
    }
  }
) as any;
const WAMessageAddressingMode = new Proxy(
  {},
  {
    get(_t, prop) {
      return (baileys as any).WAMessageAddressingMode[prop];
    }
  }
) as any;
import Contact from "../../models/Contact";
import Ticket from "../../models/Ticket";
import Message from "../../models/Message";

import { getIO } from "../../libs/socket";
import CreateMessageService, {
  MessageData,
  normalizeMessageBodyForDb
} from "../MessageServices/CreateMessageService";
import { logger } from "../../utils/logger";
import { runWithMessageProcessConcurrency } from "../../utils/messageProcessConcurrency";
import { buildChatMutexKey, runWithChatMutex } from "../../utils/ticketChatMutex";
import { getMessageCreatedAt, getMessageTimestampSeconds } from "../../helpers/messageTimestamp";
import {
  isAutomatedInboundMessage,
  isDuplicateAutomatedEcho,
  normalizeMessageBodyForComparison
} from "../../helpers/automatedMessage";
import {
  shouldSendConnectionGreeting,
  shouldSendOutOfHoursMessage,
  tryClaimConnectionGreeting
} from "../../helpers/connectionGreetingLimit";
import { hasOpenedComputicketChamado } from "../../helpers/flowTicketGuard";
import { isSectorMenuEnabled } from "../../helpers/companyFeatureFlags";
import {
  sectorMenuAlreadyShown,
  shouldStartSectorAutomation,
  shouldSuppressRepeatedMenu
} from "../../helpers/helpdeskAutomationGuards";
import { isSupportTicket } from "../../helpers/supportContactRouting";
import { runWithFfmpegConcurrency } from "../../utils/ffmpegConcurrency";
import CreateOrUpdateContactService from "../ContactServices/CreateOrUpdateContactService";
import FindOrCreateTicketService from "../TicketServices/FindOrCreateTicketService";
import ShowWhatsAppService from "../WhatsappService/ShowWhatsAppService";
import UpdateTicketService from "../TicketServices/UpdateTicketService";
import formatBody from "../../helpers/Mustache";
import { Store } from "../../libs/store";
import TicketTraking from "../../models/TicketTraking";
import UserRating from "../../models/UserRating";
import SendWhatsAppMessage from "./SendWhatsAppMessage";
import moment from "moment";
import Queue from "../../models/Queue";
import QueueOption from "../../models/QueueOption";
import FindOrCreateATicketTrakingService from "../TicketServices/FindOrCreateATicketTrakingService";
import VerifyCurrentSchedule from "../CompanyService/VerifyCurrentSchedule";
import User from "../../models/User";
import Setting from "../../models/Setting";
import Prompt from "../../models/Prompt";
import { cacheLayer } from "../../libs/cache";
import {
  resolveProfilePicForInboundMessage,
  scheduleContactProfilePicRefresh,
  shouldRefreshContactProfilePic
} from "../ContactServices/ContactProfilePicService";
import { provider } from "./providers";
import { debounce } from "../../helpers/Debounce";
import {
  getTranscriptionOpenAIClient,
  getLmStudioDefaultModel,
  getLmStudioContextWindowTokens
} from "../../config/openai";
import { AIProviderFactory } from "../AiServices/AIProviderFactory";
import { isBrazilianNumber, getCountryCode, formatBlockedNumberLog } from "../../helpers/ValidateBrazilianNumber";
import ffmpeg from "fluent-ffmpeg";
import {
  SpeechConfig,
  SpeechSynthesizer,
  AudioConfig
} from "microsoft-cognitiveservices-speech-sdk";
import typebotListener from "../TypebotServices/typebotListener";
import QueueIntegrations from "../../models/QueueIntegrations";
import ShowQueueIntegrationService from "../QueueIntegrationServices/ShowQueueIntegrationService";

import { FlowBuilderModel } from "../../models/FlowBuilder";
import { FlowCampaignModel } from "../../models/FlowCampaign";
import { IOpenAi } from "../../@types/openai";
import ShowPromptService from "../PromptServices/ShowPromptService";
import {
  processPromptAiReplyActions,
  buildPromptActionFormattingInstructions
} from "../AiServices/PromptReplyActionExecutor";
import {
  TRANSFER_RULES,
  completionTokenBudget,
  conversationTurns,
  formatAgentContext,
  sanitizeCustomerReply,
  signAgentMessage
} from "../AiServices/aiAgentActions";
import {
  calculateHumanDelayMs,
  randomRangeMs,
  sleepMs,
  splitHumanWhatsAppMessages
} from "../../helpers/humanReply";
import { loadAgentContext } from "../../helpers/computicketAgentApi";
import GetTicketWbot from "../../helpers/GetTicketWbot";
import { getChatJid as getChatJidFromHelper } from "../../helpers/chatJid";
import { isValidPhoneNumber as isValidPhoneNumberBase } from "../../helpers/validatePhoneNumber";
import Company from "../../models/Company";
import ListSettingsServiceOne from "../SettingServices/ListSettingsServiceOne";
import ShowUserService from "../UserServices/ShowUserService";
import ListQueuesService from "../QueueService/ListQueuesService";
import Tag from "../../models/Tag";
import ExecuteAppointmentFunction from "../AppointmentAIService/ExecuteAppointmentFunction";
import DashboardCommandService from "../AiServices/DashboardCommandService";
import { AIProviderSelector } from "../AiServices/AIProviderSelector";
import { observeLinkedGroupMessage } from "../AiServices/GroupMentionReplyService";
import { handleTechnicianAppointmentRequest } from "../AiServices/StaffAppointmentService";
import { temporaryNoticeBlock } from "../AiServices/temporaryContext";

import { IConnections, INodes } from "../WebhookService/DispatchWebHookService";
import { ActionsWebhookService } from "../WebhookService/ActionsWebhookService";
import { identifyComputicketClientFromFlow } from "../../helpers/createComputicketTicketFromFlow";
import { WebhookModel } from "../../models/Webhook";

import Whatsapp from "../../models/Whatsapp";
import fs from "node:fs";
import request from "request";

type Session = WASocket & {
  id?: number;
  store?: Store;
};

interface ImessageUpsert {
  messages: proto.IWebMessageInfo[];
  type: MessageUpsertType;
}

interface IMe {
  name: string;
  id: string;
}

interface IMessage {
  messages: WAMessage[];
  isLatest: boolean;
}

// ============================================================================
// PADRÃO DE IDENTIFICAÇÃO: chatId vs senderId
// ============================================================================
// 
// CONCEITOS FUNDAMENTAIS:
// - chatId (remoteJid): SEMPRE representa o contexto da conversa (chat)
//   - Chat privado: 5511999999999@s.whatsapp.net
//   - Grupo: 120363123456789@g.us
//   - Status/Broadcast: status@broadcast
//
// - senderId (participant): SEMPRE representa o REMETENTE REAL da mensagem
//   - Em grupos/broadcasts: msg.key.participant
//   - Em chats privados: msg.key.remoteJid (participant é null)
//
// REGRAS:
// 1. Para ENVIAR mensagens: use chatId (onde a conversa está)
// 2. Para IDENTIFICAR quem enviou: use senderId
// 3. Para VALIDAÇÕES de usuário (permissões, blacklist): use senderId
// 4. Para IDENTIFICAR o ticket/conversa: use chatId
// ============================================================================

/**
 * Extrai o identificador do CHAT (conversa) da mensagem.
 * Representa ONDE a conversa está acontecendo.
 * Use para: enviar respostas, identificar o ticket, verificar se é grupo.
 */
export const extractChatId = (msg: proto.IWebMessageInfo): string => {
  return msg.key.remoteJid || "";
};

/**
 * Extrai o identificador do REMETENTE REAL da mensagem.
 * Representa QUEM enviou a mensagem.
 * Use para: validações de usuário, permissões, histórico por usuário.
 *
 * PRIORIDADE:
 * 1. participantAlt (Baileys 7.x - PN quando principal é LID)
 * 2. participant (grupos/broadcasts)
 * 3. msg.participant (fallback)
 * 4. remoteJidAlt (Baileys 7.x)
 * 5. remoteJid (chats privados - participant é null)
 *
 * LID/PN (Baileys 7.x): Quando nenhum campo tiver número válido (isValidPhoneNumber),
 * o retorno pode ser um LID (formato numero@lid). Fluxos que exigem número de telefone
 * (ex.: criação de contato, persistência em banco) devem: (1) verificar se o valor
 * termina com @lid; (2) tentar resolver via mapeamento LID→PN (ex.: verifyContact com
 * getPNForLID) ou logar e tratar explicitamente (rejeitar ou usar LID com cuidado).
 */
export const extractSenderId = (msg: proto.IWebMessageInfo): string => {
  const key = msg.key as any;

  // Log removido para reduzir ruído - usar logger.debug se necessário para diagnóstico

  // NOVA LÓGICA: Priorizar campos que NÃO sejam LIDs
  // LIDs têm formato: numero@lid (ex: 52171554951275@lid)
  // Phone Numbers têm formato: numero@s.whatsapp.net

  const candidates = [
    { field: "participantAlt", value: key.participantAlt },
    { field: "participant", value: key.participant },
    { field: "msg.participant", value: msg.participant },
    { field: "remoteJid", value: msg.key.remoteJid },
    { field: "remoteJidAlt", value: key.remoteJidAlt }
  ];

  let selectedField = "";
  let selectedValue = "";

  // PRIMEIRA PASSAGEM: Buscar campos que NÃO sejam LIDs
  for (const candidate of candidates) {
    if (candidate.value) {
      const normalized = jidNormalizedUser(candidate.value);
      const isLid = normalized.includes("@lid");
      const number = normalized.replace(/@.*$/, "").replace(/\D/g, "");
      const isValidNumber = isValidPhoneNumber(number);

      logger.debug(`Avaliando ${candidate.field}: ${normalized} | isLid: ${isLid} | isValid: ${isValidNumber}`);

      // Priorizar campos que não sejam LID E tenham número válido
      if (!isLid && isValidNumber) {
        selectedField = candidate.field;
        selectedValue = normalized;
        // Log removido - usar logger.debug se necessário
        break;
      }
    }
  }

  // SEGUNDA PASSAGEM: Se não encontrou campo válido, usar o primeiro disponível (incluindo LID)
  if (!selectedValue) {
    logger.warn("⚠️ Nenhum campo com número válido encontrado, usando primeiro disponível");
    for (const candidate of candidates) {
      if (candidate.value) {
        selectedField = candidate.field;
        selectedValue = jidNormalizedUser(candidate.value);
        logger.warn(`⚠️ Usando campo ${selectedField} = ${selectedValue} (pode ser LID)`);
        break;
      }
    }
  }

  // Log removido para reduzir ruído - usar logger.debug se necessário para diagnóstico
  return selectedValue;
};

/**
 * Verifica se a mensagem é de um grupo.
 */
export const isGroupMessage = (msg: proto.IWebMessageInfo): boolean => {
  return msg.key.remoteJid?.endsWith("@g.us") || false;
};

/**
 * Verifica se a mensagem é de um broadcast/status.
 */
export const isBroadcastMessage = (msg: proto.IWebMessageInfo): boolean => {
  return msg.key.remoteJid === "status@broadcast";
};

/**
 * Extrai informações padronizadas da mensagem.
 * Retorna chatId, senderId e flags úteis.
 */
export const extractMessageContext = (msg: proto.IWebMessageInfo) => {
  const chatId = extractChatId(msg);
  const senderId = extractSenderId(msg);
  const isGroup = isGroupMessage(msg);
  const isBroadcast = isBroadcastMessage(msg);
  const isFromMe = msg.key.fromMe || false;

  return {
    chatId,           // Onde responder
    senderId,         // Quem enviou
    isGroup,          // É grupo?
    isBroadcast,      // É broadcast/status?
    isFromMe,         // Foi enviada por mim?
    senderNumber: senderId.replace(/@.*$/, "").replace(/\D/g, ""),
    chatNumber: chatId.replace(/@.*$/, "").replace(/\D/g, "")
  };
};

/** Re-export da função centralizada para compatibilidade com imports existentes. */
export const getChatJid = getChatJidFromHelper;

export const isNumeric = (value: string) => /^-?\d+$/.test(value);

/**
 * Valida se um número é um telefone válido (para uso em sender/contato).
 * LIDs e IDs de grupo tendem a ser rejeitados. Quando extractSenderId retorna um LID,
 * isValidPhoneNumber(extraído) será false; use getPNForLID ou verifyContact para resolver.
 * Implementação em helpers/validatePhoneNumber; re-export com log para compatibilidade.
 */
export const isValidPhoneNumber = (number: string): boolean => {
  const result = isValidPhoneNumberBase(number);
  if (result) {
    logger.debug(`✅ Número válido: ${number.replace(/\D/g, "")}`);
  }
  return result;
};

const writeFileAsync = promisify(writeFile);

const getTypeMessage = (msg: proto.IWebMessageInfo): string => {
  return getContentType(msg.message);
};

function hasCaption(title: string, fileName: string) {
  if (!title || !fileName) return false;

  const fileNameExtension = fileName.substring(fileName.lastIndexOf('.') + 1);

  return !fileName.includes(`${title}.${fileNameExtension}`)
}

export function validaCpfCnpj(val) {
  if (val.length == 11) {
    var cpf = val.trim();

    cpf = cpf.replace(/\./g, "");
    cpf = cpf.replace("-", "");
    cpf = cpf.split("");

    var v1 = 0;
    var v2 = 0;
    var aux = false;

    for (var i = 1; cpf.length > i; i++) {
      if (cpf[i - 1] != cpf[i]) {
        aux = true;
      }
    }

    if (aux == false) {
      return false;
    }

    for (var i = 0, p = 10; cpf.length - 2 > i; i++, p--) {
      v1 += cpf[i] * p;
    }

    v1 = (v1 * 10) % 11;

    if (v1 == 10) {
      v1 = 0;
    }

    if (v1 != cpf[9]) {
      return false;
    }

    for (var i = 0, p = 11; cpf.length - 1 > i; i++, p--) {
      v2 += cpf[i] * p;
    }

    v2 = (v2 * 10) % 11;

    if (v2 == 10) {
      v2 = 0;
    }

    if (v2 != cpf[10]) {
      return false;
    } else {
      return true;
    }
  } else if (val.length == 14) {
    var cnpj = val.trim();

    cnpj = cnpj.replace(/\./g, "");
    cnpj = cnpj.replace("-", "");
    cnpj = cnpj.replace("/", "");
    cnpj = cnpj.split("");

    var v1 = 0;
    var v2 = 0;
    var aux = false;

    for (var i = 1; cnpj.length > i; i++) {
      if (cnpj[i - 1] != cnpj[i]) {
        aux = true;
      }
    }

    if (aux == false) {
      return false;
    }

    for (var i = 0, p1 = 5, p2 = 13; cnpj.length - 2 > i; i++, p1--, p2--) {
      if (p1 >= 2) {
        v1 += cnpj[i] * p1;
      } else {
        v1 += cnpj[i] * p2;
      }
    }

    v1 = v1 % 11;

    if (v1 < 2) {
      v1 = 0;
    } else {
      v1 = 11 - v1;
    }

    if (v1 != cnpj[12]) {
      return false;
    }

    for (var i = 0, p1 = 6, p2 = 14; cnpj.length - 1 > i; i++, p1--, p2--) {
      if (p1 >= 2) {
        v2 += cnpj[i] * p1;
      } else {
        v2 += cnpj[i] * p2;
      }
    }

    v2 = v2 % 11;

    if (v2 < 2) {
      v2 = 0;
    } else {
      v2 = 11 - v2;
    }

    if (v2 != cnpj[13]) {
      return false;
    } else {
      return true;
    }
  } else {
    return false;
  }
}

function timeout(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function sleep(time: number) {
  await timeout(time);
}

export const sendMessageImage = async (
  wbot: Session,
  contact,
  ticket: Ticket,
  url: string,
  caption: string
) => {
  let sentMessage;
  // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
  // Em grupos, contact é o remetente, mas devemos enviar para o grupo (ticket.contact)
  const chatJid = getChatJid(ticket);

  try {
    sentMessage = await wbot.sendMessage(
      chatJid,
      {
        image: url
          ? { url }
          : fs.readFileSync(`public/temp/${caption}-${makeid(10)}`),
        fileName: caption,
        caption: caption,
        mimetype: "image/jpeg"
      }
    );
  } catch (error) {
    sentMessage = await wbot.sendMessage(
      chatJid,
      {
        text: formatBody(
          "Não consegui enviar a imagem, tente novamente!",
          contact
        )
      }
    );
  }
  verifyMessage(sentMessage, ticket, contact);
};

export const sendMessageLink = async (
  wbot: Session,
  contact: Contact,
  ticket: Ticket,
  url: string,
  caption: string
) => {
  let sentMessage;
  // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
  const chatJid = getChatJid(ticket);

  try {
    sentMessage = await wbot.sendMessage(
      chatJid,
      {
        document: url
          ? { url }
          : fs.readFileSync(`public/temp/${caption}-${makeid(10)}`),
        fileName: caption,
        caption: caption,
        mimetype: "application/pdf"
      }
    );
  } catch (error) {
    sentMessage = await wbot.sendMessage(
      chatJid,
      {
        text: formatBody("Não consegui enviar o PDF, tente novamente!", contact)
      }
    );
  }
  verifyMessage(sentMessage, ticket, contact);
};

export function makeid(length) {
  var result = "";
  var characters =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  var charactersLength = characters.length;
  for (var i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * charactersLength));
  }
  return result;
}

const getBodyButton = (msg: proto.IWebMessageInfo): string => {
  if (
    msg.key.fromMe &&
    msg?.message?.viewOnceMessage?.message?.buttonsMessage?.contentText
  ) {
    let bodyMessage = `*${msg?.message?.viewOnceMessage?.message?.buttonsMessage?.contentText}*`;

    for (const buton of msg.message?.viewOnceMessage?.message?.buttonsMessage
      ?.buttons) {
      bodyMessage += `\n\n${buton.buttonText?.displayText}`;
    }
    return bodyMessage;
  }

  if (msg.key.fromMe && msg?.message?.viewOnceMessage?.message?.listMessage) {
    let bodyMessage = `*${msg?.message?.viewOnceMessage?.message?.listMessage?.description}*`;
    for (const buton of msg.message?.viewOnceMessage?.message?.listMessage
      ?.sections) {
      for (const rows of buton.rows) {
        bodyMessage += `\n\n${rows.title}`;
      }
    }

    return bodyMessage;
  }
};

const msgLocation = (image, latitude, longitude) => {
  if (image) {
    var b64 = Buffer.from(image).toString("base64");

    let data = `data:image/png;base64, ${b64} | https://maps.google.com/maps?q=${latitude}%2C${longitude}&z=17&hl=pt-BR|${latitude}, ${longitude} `;
    return data;
  }
};

const mentionedJidsOf = (msg: proto.IWebMessageInfo): string[] => {
  const bags = [
    msg.message?.extendedTextMessage?.contextInfo?.mentionedJid,
    msg.message?.imageMessage?.contextInfo?.mentionedJid,
    msg.message?.videoMessage?.contextInfo?.mentionedJid,
    msg.message?.documentMessage?.contextInfo?.mentionedJid,
    msg.message?.audioMessage?.contextInfo?.mentionedJid,
    msg.message?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo?.mentionedJid
  ];
  const jids: string[] = [];
  for (const bag of bags) {
    if (!Array.isArray(bag)) continue;
    for (const item of bag) {
      if (typeof item === "string" && item.trim()) jids.push(item);
    }
  }
  return jids;
};

const editedPayloadOf = (msg: proto.IWebMessageInfo): any =>
  msg.message?.editedMessage?.message?.protocolMessage?.editedMessage || null;

const quoteContextsOf = (msg: proto.IWebMessageInfo): any[] => {
  const content = extractMessageContent(msg.message) || msg.message;
  const edited = editedPayloadOf(msg);
  return [
    content?.extendedTextMessage?.contextInfo,
    content?.imageMessage?.contextInfo,
    content?.videoMessage?.contextInfo,
    content?.documentMessage?.contextInfo,
    content?.audioMessage?.contextInfo,
    content?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo,
    edited?.extendedTextMessage?.contextInfo,
    edited?.imageMessage?.contextInfo,
    edited?.videoMessage?.contextInfo,
    edited?.documentMessage?.contextInfo,
    msg.message?.extendedTextMessage?.contextInfo
  ].filter(Boolean);
};

const quotedContextOf = (
  msg: proto.IWebMessageInfo
): { body: string; participant: string } | null => {
  const info = quoteContextsOf(msg).find(item => item?.quotedMessage || item?.participant);
  const quoted = info?.quotedMessage;
  if (!quoted && !info?.participant) return null;
  const inner = quoted ? extractMessageContent(quoted) || quoted : null;
  const body = (
    inner?.conversation ||
    inner?.extendedTextMessage?.text ||
    inner?.imageMessage?.caption ||
    inner?.videoMessage?.caption ||
    inner?.documentMessage?.caption ||
    ""
  ).trim();
  if (!body && !info?.participant) return null;
  return { body: body.slice(0, 1500), participant: info?.participant || "" };
};

/** Edição costuma chegar sem a citação. Recupera o texto citado já gravado. */
const quotedContextOfMessage = async (
  msg: proto.IWebMessageInfo
): Promise<{ body: string; participant: string } | null> => {
  const direct = quotedContextOf(msg);
  if (direct?.body) return direct;
  const stanzaId = getQuotedMessageId(msg);
  if (stanzaId) {
    const stored = await Message.findOne({ where: { id: String(stanzaId) } });
    if (stored?.body) {
      return { body: String(stored.body).slice(0, 1500), participant: direct?.participant || "" };
    }
  }
  const originalId = msg.message?.editedMessage?.message?.protocolMessage?.key?.id;
  if (!originalId) return direct;
  const original = await Message.findOne({
    where: { id: String(originalId) },
    include: [{ model: Message, as: "quotedMsg" }]
  });
  const quotedBody = (original as Message & { quotedMsg?: Message })?.quotedMsg?.body;
  if (!quotedBody) return direct;
  return { body: String(quotedBody).slice(0, 1500), participant: direct?.participant || "" };
};

export const getBodyMessage = (msg: proto.IWebMessageInfo): string | null => {
  try {
    let type = getTypeMessage(msg);

    const types = {
      conversation: msg?.message?.conversation,
      editedMessage:
        msg?.message?.editedMessage?.message?.protocolMessage?.editedMessage
          ?.conversation ||
        msg?.message?.editedMessage?.message?.protocolMessage?.editedMessage
          ?.extendedTextMessage?.text,
      imageMessage: msg.message?.imageMessage?.caption,
      videoMessage: msg.message?.videoMessage?.caption,
      extendedTextMessage: msg.message?.extendedTextMessage?.text,
      buttonsResponseMessage:
        msg.message?.buttonsResponseMessage?.selectedButtonId,
      templateButtonReplyMessage:
        msg.message?.templateButtonReplyMessage?.selectedId,
      messageContextInfo:
        msg.message?.buttonsResponseMessage?.selectedButtonId ||
        msg.message?.listResponseMessage?.title,
      buttonsMessage:
        getBodyButton(msg) ||
        msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId,
      viewOnceMessage:
        getBodyButton(msg) ||
        msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId,
      stickerMessage: "sticker",
      contactMessage: msg.message?.contactMessage?.vcard,
      contactsArrayMessage: "varios contatos",
      //locationMessage: `Latitude: ${msg.message.locationMessage?.degreesLatitude} - Longitude: ${msg.message.locationMessage?.degreesLongitude}`,
      locationMessage: msgLocation(
        msg.message?.locationMessage?.jpegThumbnail,
        msg.message?.locationMessage?.degreesLatitude,
        msg.message?.locationMessage?.degreesLongitude
      ),
      liveLocationMessage: `Latitude: ${msg.message?.liveLocationMessage?.degreesLatitude} - Longitude: ${msg.message?.liveLocationMessage?.degreesLongitude}`,
      documentMessage: msg.message?.documentMessage?.caption,
      documentWithCaptionMessage:
        msg.message?.documentWithCaptionMessage?.message?.documentMessage
          ?.caption,
      audioMessage: "Áudio",
      listMessage:
        getBodyButton(msg) || msg.message?.listResponseMessage?.title,
      listResponseMessage:
        msg.message?.listResponseMessage?.singleSelectReply?.selectedRowId,
      reactionMessage: msg.message?.reactionMessage?.text || "reaction"
    };

    const objKey = Object.keys(types).find(key => key === type);

    if (!objKey) {
      logger.warn(`#### Nao achou o type 152: ${type}
${JSON.stringify(msg)}`);
      Sentry.setExtra("Mensagem", { BodyMsg: msg.message, msg, type });
      Sentry.captureException(
        new Error("Novo Tipo de Mensagem em getTypeMessage")
      );
    }
    return types[type];
  } catch (error) {
    Sentry.setExtra("Error getTypeMessage", { msg, BodyMsg: msg.message });
    Sentry.captureException(error);
    console.log(error);
  }
};

export const getQuotedMessage = (msg: proto.IWebMessageInfo): any => {
  const body =
    msg.message.imageMessage.contextInfo ||
    msg.message.videoMessage.contextInfo ||
    msg.message?.documentMessage ||
    msg.message.extendedTextMessage.contextInfo ||
    msg.message.buttonsResponseMessage.contextInfo ||
    msg.message.listResponseMessage.contextInfo ||
    msg.message.templateButtonReplyMessage.contextInfo ||
    msg.message.buttonsResponseMessage?.contextInfo ||
    msg?.message?.buttonsResponseMessage?.selectedButtonId ||
    msg.message.listResponseMessage?.singleSelectReply?.selectedRowId ||
    msg?.message?.listResponseMessage?.singleSelectReply.selectedRowId ||
    msg.message.listResponseMessage?.contextInfo;
  msg.message.senderKeyDistributionMessage;

  // testar isso

  return extractMessageContent(body[Object.keys(body).values().next().value]);
};
export const getQuotedMessageId = (msg: proto.IWebMessageInfo) => {
  // Reações usam reactionMessage.key.id para referenciar a mensagem reagida
  if (msg?.message?.reactionMessage) {
    return msg.message.reactionMessage?.key?.id ?? null;
  }
  const body = extractMessageContent(msg.message)[
    Object.keys(msg?.message).values().next().value
  ];
  return (
    body?.contextInfo?.stanzaId ||
    quoteContextsOf(msg).map(item => item?.stanzaId).find(Boolean) ||
    null
  );
};

const getMeSocket = (wbot: Session): IMe => {
  return {
    id: jidNormalizedUser((wbot as WASocket).user.id),
    name: (wbot as WASocket).user.name
  };
};

/**
 * Obtém o JID do REMETENTE da mensagem.
 * 
 * IMPORTANTE: Esta função retorna QUEM enviou a mensagem, não onde responder.
 * - Em grupos: retorna o participant (membro que enviou)
 * - Em privado: retorna o remoteJid (é o próprio remetente)
 * - Se fromMe: retorna o JID do bot
 * 
 * @deprecated Prefira usar extractSenderId() para novo código
 */
const getSenderMessage = (
  msg: proto.IWebMessageInfo,
  wbot: Session
): string => {
  const me = getMeSocket(wbot);
  if (msg.key.fromMe) return me.id;

  // Usa a função padronizada para extrair o senderId
  return extractSenderId(msg);
};

/**
 * Obtém os dados do CONTATO associado à mensagem.
 * 
 * LÓGICA:
 * - Mensagem enviada por mim em PRIVADO: contato é o DESTINATÁRIO (remoteJid/chatId)
 * - Mensagem recebida em PRIVADO: contato é o REMETENTE (senderId = remoteJid)
 * - Mensagem em GRUPO: contato é o REMETENTE (senderId = participant)
 * 
 * Isso é necessário porque em tickets privados, quando ENVIAMOS uma mensagem,
 * o ticket deve ser do contato para quem enviamos, não nosso.
 */
const getContactMessage = async (msg: proto.IWebMessageInfo, wbot: Session) => {
  const { chatId, senderId, isGroup, isFromMe } = extractMessageContext(msg);
  let contactJid: string;

  // Log removido para reduzir ruído

  // Lógica de identificação do contato:
  // 1. Mensagem enviada por mim em chat privado → contato é o DESTINATÁRIO (chatId)
  // 2. Qualquer outro caso → contato é o REMETENTE (senderId)
  if (!isGroup && isFromMe) {
    // Em privado, quando EU envio, o contato do ticket é o destinatário
    const key = msg.key as any;
    contactJid = key.remoteJidAlt || chatId;
    // Log removido para reduzir ruído
  } else {
    // Em grupos ou mensagens recebidas, o contato é quem enviou
    contactJid = senderId;
    // Log removido para reduzir ruído
  }

  // Extrair número limpo do JID
  const rawNumber = contactJid ? contactJid.replace(/@.*$/, "").replace(/\D/g, "") : "";

  const result = {
    id: contactJid || "",
    name: isFromMe ? rawNumber : msg.pushName
  };

  // Log removido para reduzir ruído - usar logger.debug se necessário para diagnóstico

  return result;
};

const DOWNLOAD_MEDIA_TIMEOUT_MS = 30000;

const downloadMedia = async (msg: proto.IWebMessageInfo) => {
  let buffer;
  let timer: NodeJS.Timeout | null = null;
  try {
    // Garantir que msg tem key antes de passar para downloadMediaMessage
    if (!msg.key) {
      throw new Error("Message key is missing");
    }
    buffer = await Promise.race([
      downloadMediaMessage(msg as WAMessage, "buffer", {}),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`downloadMediaMessage timeout (${DOWNLOAD_MEDIA_TIMEOUT_MS}ms)`)),
          DOWNLOAD_MEDIA_TIMEOUT_MS
        );
      })
    ]);
    if (!buffer || (Buffer.isBuffer(buffer) && buffer.length === 0)) {
      throw new Error("Empty media buffer");
    }
  } catch (err) {
    console.error("Erro ao baixar mídia:", err);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }

  let filename = msg.message?.documentMessage?.fileName || "";

  const mineType =
    msg.message?.imageMessage ||
    msg.message?.audioMessage ||
    msg.message?.videoMessage ||
    msg.message?.stickerMessage ||
    msg.message?.documentMessage ||
    msg.message?.documentWithCaptionMessage?.message?.documentMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage
      ?.imageMessage ||
    msg.message?.extendedTextMessage?.contextInfo?.quotedMessage?.videoMessage;

  if (!mineType) console.log(msg);

  if (!mineType) {
    return null;
  }

  const resolvedMime = mineType.mimetype || "application/octet-stream";

  if (!filename) {
    const ext = mimeExtension(resolvedMime);
    filename = `${new Date().getTime()}.${ext}`;
  } else {
    filename = `${new Date().getTime()}_${filename}`;
  }

  const media = {
    data: buffer,
    mimetype: resolvedMime,
    filename
  };

  return media;
};

/**
 * Resolve ou cria contato a partir do remetente da mensagem (msgContact.id pode vir de extractSenderId).
 * Quando o id é um LID (numero@lid), tentamos resolver para PN via getPNForLID antes de validar
 * número; fluxos que dependem de número de telefone devem usar verifyContact para obter contato.
 */
/**
 * Foto de perfil: caminho rápido na mensagem; download em background.
 */
const verifyContact = async (
  msgContact: IMe,
  wbot: Session,
  companyId: number
): Promise<Contact> => {
  // Normalizar o ID do contato para garantir formato correto
  const normalizedContactId = msgContact.id.includes("g.us")
    ? msgContact.id
    : jidNormalizedUser(msgContact.id);

  const isGroup = normalizedContactId.includes("g.us");

  // Extrair número do JID normalizado (remove @s.whatsapp.net ou @g.us)
  let contactNumber = isGroup
    ? normalizedContactId
    : normalizedContactId.replace(/@.*$/, "").replace(/\D/g, "");

  // Log removido para reduzir ruído - usar logger.debug se necessário para diagnóstico

  // Tentar resolver LID para PN (Phone Number)
  if (!isGroup && normalizedContactId.includes("@lid")) {
    // Log removido para reduzir ruído

    // ESTRATÉGIA 1: Usar lidMapping.getPNForLID
    const lidMappingStore = (wbot as any)?.signalRepository?.lidMapping;
    const getPNForLID = lidMappingStore?.getPNForLID;
    if (typeof getPNForLID === "function") {
      try {
        const pn = await Promise.resolve(getPNForLID(normalizedContactId));
        if (pn) {
          const resolvedNumber = pn.replace(/@.*$/, "").replace(/\D/g, "");
          // Log removido para reduzir ruído
          contactNumber = resolvedNumber;
        } else {
          logger.warn('⚠️ LID não pôde ser resolvido via lidMapping - retornou null');
        }
      } catch (e) {
        logger.error('❌ Erro ao resolver LID via lidMapping:', e);
        Sentry.captureException(e);
      }
    } else {
      logger.warn('⚠️ Função getPNForLID não disponível no wbot');
    }

    // ESTRATÉGIA 2: Se ainda inválido, tentar onWhatsApp (com timeout de 5s para não bloquear)
    if (!isValidPhoneNumber(contactNumber)) {
      try {
        const timeout = new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error("onWhatsApp timeout")), 5000)
        );
        const onWhatsAppResult = await Promise.race([
          wbot.onWhatsApp(normalizedContactId),
          timeout
        ]) as Awaited<ReturnType<typeof wbot.onWhatsApp>> | null;
        if (onWhatsAppResult && onWhatsAppResult.length > 0) {
          const jid = onWhatsAppResult[0].jid;
          const phoneNumber = jid.replace(/@.*$/, "").replace(/\D/g, "");
          contactNumber = phoneNumber;
        } else {
          logger.warn('⚠️ onWhatsApp não retornou resultados');
        }
      } catch (e) {
        logger.warn('⚠️ onWhatsApp falhou ou timeout (LID resolution):', (e as Error)?.message);
      }
    }

    // ESTRATÉGIA 3: Se o JID original for diferente, tentar usar ele
    if (!isValidPhoneNumber(contactNumber) && msgContact.id !== normalizedContactId) {
      // Log removido para reduzir ruído
      const originalNumber = msgContact.id.replace(/@.*$/, "").replace(/\D/g, "");
      if (isValidPhoneNumber(originalNumber)) {
        // Log removido para reduzir ruído
        contactNumber = originalNumber;
      }
    }
  }

  // VALIDAÇÃO DO NÚMERO EXTRAÍDO
  if (!isGroup) {
    const isValid = isValidPhoneNumber(contactNumber);

    // Log removido para reduzir ruído - usar logger.debug se necessário para diagnóstico

    if (!isValid) {
      logger.error('❌ NÚMERO INVÁLIDO DETECTADO!', {
        número: contactNumber,
        comprimento: contactNumber.length,
        jidOriginal: msgContact.id,
        jidNormalizado: normalizedContactId,
        empresa: companyId
      });

      Sentry.setExtra("Número Inválido Detectado", {
        número: contactNumber,
        comprimento: contactNumber.length,
        jidOriginal: msgContact.id,
        jidNormalizado: normalizedContactId,
        empresa: companyId
      });
      Sentry.captureMessage("CRÍTICO: Número de telefone inválido detectado no verifyContact");

      // IMPORTANTE: Não salvar número inválido - isso causará problemas de envio
      throw new Error(`Número de telefone inválido: ${contactNumber} (${contactNumber.length} dígitos) - JID: ${normalizedContactId}`);
    }
  }

  // Log detalhado para debug quando número parecer incorreto
  if (!isGroup) {
    // Log quando número é muito longo (possível número incorreto)
    if (contactNumber.length > 15) {
      logger.warn(`⚠️ NÚMERO SUSPEITO (muito longo): ${contactNumber} | JID original: ${msgContact.id} | JID normalizado: ${normalizedContactId} | Empresa: ${companyId}`);
      Sentry.setExtra("Número Suspeito", {
        número: contactNumber,
        jidOriginal: msgContact.id,
        jidNormalizado: normalizedContactId,
        empresa: companyId
      });
      Sentry.captureMessage("Número de contato suspeito detectado (muito longo)");
    }

    // Validar se o número começa com código de país conhecido
    if (contactNumber.length >= 10) {
      const countryCode = contactNumber.substring(0, 2);
      const knownCountryCodes = ["55", "52", "1", "44", "49", "33", "34", "39", "41", "43", "45", "46", "47", "48", "51", "53", "54", "56", "57", "58", "60", "61", "62", "63", "64", "65", "66", "81", "82", "84", "86", "90", "91", "92", "93", "94", "95", "98"];

      if (!knownCountryCodes.includes(countryCode) && contactNumber.length > 12) {
        logger.warn(`⚠️ NÚMERO COM CÓDIGO DE PAÍS NÃO RECONHECIDO: ${contactNumber} | Código: ${countryCode} | JID: ${normalizedContactId} | Empresa: ${companyId}`);
        Sentry.setExtra("Número com Código Inválido", {
          número: contactNumber,
          códigoPaís: countryCode,
          jid: normalizedContactId,
          empresa: companyId
        });
        Sentry.captureMessage("Número de contato com código de país não reconhecido");
      }
    }

    // Log informativo para todos os números (ajuda no debug)
    logger.debug(`📞 Contato processado: ${contactNumber} | JID: ${normalizedContactId} | Empresa: ${companyId}`);
  }

  // Foto: lookup e path em disco usam o número final (PN pós-LID), não o JID bruto.
  // Download em background; aqui só reusa arquivo local se já existir.
  const existingForPic = !isGroup
    ? await Contact.findOne({
        where: { number: contactNumber, companyId },
        attributes: ["id", "profilePicUrl"]
      })
    : null;

  const profilePicUrl = resolveProfilePicForInboundMessage(
    existingForPic?.profilePicUrl,
    companyId,
    contactNumber
  );

  const contactData = {
    name: msgContact?.name || contactNumber,
    number: contactNumber,
    profilePicUrl,
    isGroup,
    companyId,
    whatsappId: wbot.id
  };

  const contact = await CreateOrUpdateContactService(contactData);

  if (
    !isGroup &&
    shouldRefreshContactProfilePic(
      contact.profilePicUrl,
      companyId,
      contactNumber
    )
  ) {
    scheduleContactProfilePicRefresh(
      wbot,
      normalizedContactId,
      companyId,
      contactNumber,
      contact.id
    );
  }

  return contact;
};

const verifyQuotedMessage = async (
  msg: proto.IWebMessageInfo
): Promise<Message | null> => {
  if (!msg) return null;
  const quoted = getQuotedMessageId(msg);

  if (!quoted) return null;

  const quotedMsg = await Message.findOne({
    where: { id: quoted }
  });

  if (!quotedMsg) return null;

  return quotedMsg;
};

const sanitizeName = (name: string): string => {
  let sanitized = name.split(" ")[0];
  // Remove apenas caracteres especiais problemáticos, mantendo acentos e letras Unicode
  sanitized = sanitized.replace(/[^\p{L}\p{N}]/gu, "");
  return sanitized.substring(0, 60);
};

export const convertTextToSpeechAndSaveToFile = (
  text: string,
  filename: string,
  subscriptionKey: string,
  serviceRegion: string,
  voice: string = "pt-BR-FabioNeural",
  audioToFormat: string = "mp3"
): Promise<void> => {
  return new Promise((resolve, reject) => {
    const speechConfig = SpeechConfig.fromSubscription(
      subscriptionKey,
      serviceRegion
    );
    speechConfig.speechSynthesisVoiceName = voice;
    const audioConfig = AudioConfig.fromAudioFileOutput(`${filename}.wav`);
    const synthesizer = new SpeechSynthesizer(speechConfig, audioConfig);
    synthesizer.speakTextAsync(
      text,
      result => {
        if (result) {
          convertWavToAnotherFormat(
            `${filename}.wav`,
            `${filename}.${audioToFormat}`,
            audioToFormat
          )
            .then(output => {
              resolve();
            })
            .catch(error => {
              console.error(error);
              reject(error);
            });
        } else {
          reject(new Error("No result from synthesizer"));
        }
        synthesizer.close();
      },
      error => {
        console.error(`Error: ${error}`);
        synthesizer.close();
        reject(error);
      }
    );
  });
};

const convertWavToAnotherFormat = (
  inputPath: string,
  outputPath: string,
  toFormat: string
) => {
  return runWithFfmpegConcurrency(
    () =>
      new Promise((resolve, reject) => {
        ffmpeg()
          .input(inputPath)
          .toFormat(toFormat)
          .on("end", () => resolve(outputPath))
          .on("error", (err: { message: any }) =>
            reject(new Error(`Error converting file: ${err.message}`))
          )
          .save(outputPath);
      })
  );
};

const deleteFileSync = (path: string): void => {
  try {
    fs.unlinkSync(path);
  } catch (error) {
    console.error("Erro ao deletar o arquivo:", error);
  }
};

export const keepOnlySpecifiedChars = (str: string) => {
  return str.replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚâêîôûÂÊÎÔÛãõÃÕçÇ!?.,;:\s]/g, "");
};

/**
 * Envia mensagem automática de transferência para o cliente
 */
// Map para rastrear processamentos em andamento e evitar duplicatas (OpenAI)
const openAiProcessingLocks = new Map<string, number>();

// Map para debounce de processamento de IA (cancelar processamentos anteriores se nova mensagem chegar)
const aiProcessingDebounces = new Map<number, NodeJS.Timeout>();

const sendTransferMessage = async (
  ticket: Ticket,
  contact: Contact,
  queueId: number | null,
  userId: number | null
): Promise<void> => {
  try {
    // Verificar se a configuração de mensagem automática está habilitada
    const settingsTransfTicket = await ListSettingsServiceOne({
      companyId: ticket.companyId,
      key: "sendMsgTransfTicket"
    });

    if (settingsTransfTicket?.value !== "enabled") {
      logger.info(`Mensagem automática de transferência desabilitada para empresa ${ticket.companyId}`);
      return;
    }

    const company = await Company.findByPk(ticket.companyId);
    const language = company?.language || "pt";
    const wbot = await GetTicketWbot(ticket);

    let translatedMessage: string;

    if (queueId && userId) {
      // Transferência para fila E atendente
      const queue = await Queue.findByPk(queueId);
      const user = await User.findByPk(userId);

      const messages = {
        pt: `*Mensagem automática*:\nVocê foi transferido para o departamento *${queue?.name || "Atendimento"}* e contará com a presença de *${user?.name || "um atendente"}*\naguarde, já vamos te atender!`,
        en: `*Automatic message*:\nYou have been transferred to the *${queue?.name || "Support"}* department and will be assisted by *${user?.name || "an agent"}*\nplease wait, we'll assist you soon!`,
        es: `*Mensaje automático*:\nHas sido transferido al departamento *${queue?.name || "Atención"}* y serás atendido por *${user?.name || "un agente"}*\npor favor espera, ¡te atenderemos pronto!`
      };
      translatedMessage = messages[language as keyof typeof messages] || messages.pt;
    } else if (userId) {
      // Transferência apenas para atendente
      const user = await User.findByPk(userId);

      const messages = {
        pt: `*Mensagem automática*:\nFoi transferido para o atendente *${user?.name || "Atendente"}*\naguarde, já vamos te atender!`,
        en: `*Automatic message*:\nYou have been transferred to agent *${user?.name || "Agent"}*\nplease wait, we'll assist you soon!`,
        es: `*Mensaje automático*:\nHas sido transferido al agente *${user?.name || "Agente"}*\npor favor espera, ¡te atenderemos pronto!`
      };
      translatedMessage = messages[language as keyof typeof messages] || messages.pt;
    } else if (queueId) {
      // Transferência apenas para fila
      const queue = await Queue.findByPk(queueId);

      const messages = {
        pt: `*Mensagem automática*:\nVocê foi transferido para o departamento *${queue?.name || "Atendimento"}*\naguarde, já vamos te atender!`,
        en: `*Automatic message*:\nYou have been transferred to the *${queue?.name || "Support"}* department\nplease wait, we'll assist you soon!`,
        es: `*Mensaje automático*:\nHas sido transferido al departamento *${queue?.name || "Atención"}*\npor favor espera, ¡te atenderemos pronto!`
      };
      translatedMessage = messages[language as keyof typeof messages] || messages.pt;
    } else {
      // Sem informações suficientes
      return;
    }

    // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
    const chatJid = getChatJid(ticket);
    const transferMessage = await wbot.sendMessage(
      chatJid,
      {
        text: translatedMessage
      }
    );
    await verifyMessage(transferMessage!, ticket, contact);
    logger.info(`Mensagem automática de transferência enviada para ticket ${ticket.id}`);
  } catch (error: any) {
    logger.error(`Erro ao enviar mensagem automática de transferência: ${error.message}`);
    // Não lançar erro para não interromper o fluxo de transferência
  }
};

// Função para detectar se a mensagem é um comando de agendamento ou tarefa
const detectCommandType = (message: string): "appointment" | "task" | "none" => {
  const lower = message.toLowerCase().trim();
  
  const appointmentKeywords = [
    "agende", "agendar", "agendamento", "agendamentos",
    "marcar reunião", "marcar encontro", "marcar consulta", "marcar compromisso", "marcar",
    "criar agendamento", "criar reunião", "criar encontro", "criar compromisso",
    "reunião", "reuniões", "encontro", "encontros",
    "compromisso", "compromissos",
    "horário", "horario", "horários", "horarios",
    "agenda", "agendar para", "marcar para",
    "quero agendar", "preciso agendar", "vou agendar",
    "marcar uma", "agendar uma", "fazer um agendamento",
    "agende uma reunião", "agendar uma reunião", "marcar uma reunião",
    "agende uma", "agendar uma", "agende para", "agendar para"
  ];
  
  const taskKeywords = [
    "criar tarefa", "criar uma tarefa", "nova tarefa",
    "tarefa", "tarefas",
    "lembre-me", "lembrar", "lembre", "me lembre",
    "lembrar de", "não esquecer", "nao esquecer",
    "criar lembrete", "lembrete"
  ];
  
  // "agende" e "agendar" sempre indicam agendamento
  const alwaysAppointment = ["agende", "agendar", "agendamento", "agendamentos", "agenda"];
  if (alwaysAppointment.some(keyword => lower.includes(keyword))) {
    return "appointment";
  }
  
  // Verificar outras palavras-chave
  if (appointmentKeywords.some(keyword => lower.includes(keyword))) {
    return "appointment";
  }
  
  if (taskKeywords.some(keyword => lower.includes(keyword))) {
    return "task";
  }
  
  return "none";
};

const readCustomerImage = async (
  msg: proto.IWebMessageInfo,
  mediaSent: Message | undefined,
  publicFolder: string
): Promise<{ mimeType: string; data: string } | null> => {
  if (!msg.message?.imageMessage || !mediaSent) return null;
  const storedName = typeof (mediaSent as any).getDataValue === "function"
    ? (mediaSent as any).getDataValue("mediaUrl")
    : mediaSent.mediaUrl;
  const filename = String(storedName || "").split("/").pop();
  if (!filename) return null;
  const mimeType = msg.message.imageMessage.mimetype || "image/jpeg";
  if (!mimeType.startsWith("image/")) return null;
  try {
    const filePath = path.join(publicFolder, filename);
    const info = await stat(filePath);
    if (info.size <= 0 || info.size > 7 * 1024 * 1024) return null;
    const data = await readFile(filePath);
    return { mimeType, data: data.toString("base64") };
  } catch (err: any) {
    logger.warn(`readCustomerImage: ${err.message}`);
    return null;
  }
};

const handleOpenAi = async (
  msg: proto.IWebMessageInfo,
  wbot: Session,
  ticket: Ticket,
  contact: Contact,
  mediaSent: Message | undefined,
  ticketTraking: TicketTraking = null,
  openAiSettings = null
): Promise<void> => {

  // REGRA PARA DESABILITAR O BOT PARA ALGUM CONTATO
  if (contact.disableBot) {
    return;
  }

  if (!ticket.isGroup) {
    const staffBody = getBodyMessage(msg) || "";
    if (staffBody) {
      try {
        const handled = await handleTechnicianAppointmentRequest({
          ticket,
          contact,
          body: staffBody,
          messageId: msg.key.id || ""
        });
        if (handled) return;
      } catch (err: any) {
        logger.warn(`Agendamento pelo número do técnico: ${err?.message || err}`);
      }
    }
  }

  if (ticket.userId || ticket.isGroup) {
    logger.info(`handleOpenAi: bot parado no ticket ${ticket.id} (atendente humano ou grupo)`);
    return;
  }

  const bodyMessage = getBodyMessage(msg);
  const isCustomerImage = !!msg.message?.imageMessage;

  if (!bodyMessage && !isCustomerImage) {
    logger.debug(`handleOpenAi: Sem bodyMessage para ticket ${ticket.id}`);
    return;
  }

  // Lock para evitar processamento duplicado da mesma mensagem
  const messageId = msg.key.id || `${ticket.id}-${Date.now()}`;
  const lockKey = `openai-${ticket.id}-${messageId}`;
  
  // Verificar se já está processando
  if (openAiProcessingLocks.has(lockKey)) {
    const lockTime = openAiProcessingLocks.get(lockKey)!;
    const timeSinceLock = Date.now() - lockTime;
    
    // Se o lock é muito antigo (>30s), pode ser um lock travado, remover
    if (timeSinceLock > 30000) {
      logger.warn(`Lock antigo detectado e removido (OpenAI): ${lockKey} (${timeSinceLock}ms)`);
      openAiProcessingLocks.delete(lockKey);
    } else {
      logger.warn(`Mensagem já está sendo processada (OpenAI), ignorando duplicata: ${lockKey}`);
      return;
    }
  }
  
  // Adicionar lock
  openAiProcessingLocks.set(lockKey, Date.now());
  
  // Timeout de segurança para remover lock (30 segundos)
  setTimeout(() => {
    if (openAiProcessingLocks.has(lockKey)) {
      openAiProcessingLocks.delete(lockKey);
      logger.debug(`Lock removido automaticamente (timeout): ${lockKey}`);
    }
  }, 30000);

  let prompt = null;

  // Primeiro, tentar usar openAiSettings se fornecido
  if (openAiSettings) {
    prompt = openAiSettings;
    logger.info(`handleOpenAi: Usando openAiSettings fornecido`);
  }

  // O prompt da conexão só atende enquanto o ticket ainda não tem fila.
  if (!prompt && !ticket.queueId) {
    try {
      const whatsappData = await ShowWhatsAppService(wbot.id, ticket.companyId);
      prompt = whatsappData.prompt;
      if (prompt) {
        logger.info(`handleOpenAi: Prompt encontrado no WhatsApp - ${prompt.name}, Provider: ${prompt.provider}`);
      }
    } catch (err: any) {
      logger.error(`handleOpenAi: Erro ao buscar WhatsApp: ${err.message}`);
    }
  }

  // Se não encontrou no WhatsApp, tentar buscar pelo promptId do ticket
  if (!prompt && ticket.promptId) {
    try {
      const ticketPrompt = await ShowPromptService({
        promptId: ticket.promptId,
        companyId: ticket.companyId
      });
      if (ticketPrompt) {
        prompt = ticketPrompt;
        logger.info(`handleOpenAi: Prompt encontrado no ticket - ${prompt.name}, Provider: ${prompt.provider}`);
      }
    } catch (err: any) {
      logger.error(`handleOpenAi: Erro ao buscar prompt do ticket: ${err.message}`);
    }
  }

  // Se ainda não encontrou, tentar buscar da fila
  if (!prompt && !isNil(ticket?.queue?.prompt)) {
    prompt = ticket.queue.prompt;
    logger.info(`handleOpenAi: Prompt encontrado na fila - ${prompt.name}, Provider: ${prompt.provider}`);
  }

  // Se ainda não encontrou, tentar buscar pelo promptId do WhatsApp diretamente
  if (!prompt && !ticket.queueId && wbot.id) {
    try {
      const whatsapp = await ShowWhatsAppService(wbot.id, ticket.companyId);
      if (whatsapp?.promptId) {
        const whatsappPrompt = await ShowPromptService({
          promptId: whatsapp.promptId,
          companyId: ticket.companyId
        });
        if (whatsappPrompt) {
          prompt = whatsappPrompt;
          logger.info(`handleOpenAi: Prompt encontrado pelo promptId do WhatsApp - ${prompt.name}, Provider: ${prompt.provider}`);
        }
      }
    } catch (err: any) {
      logger.error(`handleOpenAi: Erro ao buscar prompt pelo promptId do WhatsApp: ${err.message}`);
    }
  }

  if (!prompt) {
    logger.warn(`⚠️ handleOpenAi: Prompt não encontrado - Ticket: ${ticket.id}, WhatsApp: ${wbot.id}, Empresa: ${ticket.companyId}`);
    return;
  }

  if (prompt.provider) {
    logger.info(`🤖 handleOpenAi: Provider selecionado no prompt: '${prompt.provider}'`);
  }

  const providers = await AIProviderFactory.getAvailableProviders(ticket.companyId);
  const targetProvider = (prompt.provider || "openai").toLowerCase();
  const providerAvailable =
    targetProvider === "gemini" ? providers.gemini : providers.openai;

  if (!providerAvailable) {
    logger.error(
      targetProvider === "gemini"
        ? "Gemini não configurado: defina GEMINI_API_KEY no backend."
        : "LM Studio não configurado: defina LM_STUDIO_BASE_URL no backend."
    );
    openAiProcessingLocks.delete(lockKey);
    return;
  }

  logger.info(`✅ handleOpenAi: Iniciando bot - Ticket: ${ticket.id}, Prompt: ${prompt.name || 'N/A'}`);

  if (msg.messageStubType) return;

  // PRIORIDADE: Verificar se a mensagem é um comando de agendamento/tarefa ANTES de processar com IA
  const commandType = detectCommandType(bodyMessage || "");
  
  if (commandType !== "none" && prompt.permitirCriarAgendamentos) {
    try {
      logger.info(`🔍 [OpenAI] Comando detectado: ${commandType} - Processando...`);
      
      // Buscar userId: usar do ticket se disponível, senão buscar primeiro usuário da empresa
      let userId = ticket.userId;
      if (!userId) {
        const ticketUser = await User.findOne({
          where: { companyId: ticket.companyId },
          order: [["id", "ASC"]],
          limit: 1
        });
        userId = ticketUser?.id || 1; // Fallback para userId padrão
      }
      
      const commandResult = await DashboardCommandService({
        companyId: ticket.companyId,
        userId,
        command: bodyMessage
      });

      logger.info(`📋 [OpenAI] Resultado do comando:`, {
        success: commandResult.success,
        action: commandResult.action,
        hasTask: !!commandResult.task,
        hasAppointment: !!commandResult.appointment
      });

      // Se o comando foi executado com sucesso, enviar mensagem automática SEM chamar IA
      if (commandResult.success) {
        let responseText = "";
        
        if (commandResult.action === "create_task" && commandResult.task) {
          responseText = `✅ Tarefa criada com sucesso!\n\n📋 ${commandResult.task.title}`;
          if (commandResult.task.description) {
            responseText += `\n\n${commandResult.task.description}`;
          }
          if (commandResult.task.dueDate) {
            const dueDate = new Date(commandResult.task.dueDate);
            responseText += `\n\n📅 Prazo: ${dueDate.toLocaleString("pt-BR", {
              day: "2-digit",
              month: "2-digit",
              year: "numeric",
              hour: "2-digit",
              minute: "2-digit"
            })}`;
          }
        } else if (commandResult.action === "create_appointment" && commandResult.appointment) {
          responseText = `✅ Agendamento concluído!\n\n📅 ${commandResult.appointment.title}`;
          if (commandResult.appointment.description) {
            responseText += `\n\n${commandResult.appointment.description}`;
          }
          if (commandResult.appointment.startTime) {
            const startTime = new Date(commandResult.appointment.startTime);
            const endTime = commandResult.appointment.endTime 
              ? new Date(commandResult.appointment.endTime)
              : new Date(startTime.getTime() + 60 * 60 * 1000);
            
            const startDateStr = startTime.toLocaleDateString("pt-BR", {
              day: "2-digit",
              month: "2-digit",
              year: "numeric"
            });
            const startTimeStr = startTime.toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit"
            });
            const endTimeStr = endTime.toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit"
            });
            
            responseText += `\n\n🕐 Horário: ${startDateStr} das ${startTimeStr} às ${endTimeStr}`;
          }
        } else {
          responseText = commandResult.message || "✅ Comando executado com sucesso!";
        }

        logger.info(`✅ [OpenAI] ${commandResult.action === "create_appointment" ? "Agendamento" : "Tarefa"} criado com sucesso - Enviando mensagem automática`);
        
        // Delay curto humanizado (1s-2s) para comandos rápidos e retornar SEM chamar IA
        await sleepMs(randomRangeMs(1000, 2000));
        const chatJid = getChatJid(ticket);
        const sentMessage = await wbot.sendMessage(chatJid, {
          text: responseText
        });
        await verifyMessage(sentMessage!, ticket, contact);
        openAiProcessingLocks.delete(lockKey); // Remover lock antes de retornar
        return;
      } else {
        // Comando não foi executado - continuar com IA para explicar o problema
        logger.warn(`⚠️ [OpenAI] Comando não executado: ${commandResult.message}`);
        // Continuar com o fluxo normal da IA para que ela possa explicar o problema
      }
    } catch (err: any) {
      logger.error(`❌ [OpenAI] Erro ao processar comando no chat:`, err);
      // Em caso de erro, enviar mensagem de erro e retornar SEM chamar IA
      const chatJid = getChatJid(ticket);
      const errorResponseText = `❌ Não foi possível processar o comando: ${err.message || "Erro desconhecido"}. Por favor, tente novamente.`;
      const sentErrorMessage = await wbot.sendMessage(chatJid, {
        text: errorResponseText
      });
      await verifyMessage(sentErrorMessage!, ticket, contact);
      openAiProcessingLocks.delete(lockKey); // Remover lock antes de retornar
      return;
    }
  }

  const publicFolder: string = path.resolve(
    __dirname,
    "..",
    "..",
    "..",
    "public"
  );

  const providerForChat = await AIProviderSelector.getProvider(
    ticket.companyId,
    "chat",
    prompt.provider
  );

  // Limitar histórico para não consumir todos os tokens
  // Pegar apenas as últimas mensagens relevantes (máximo 10 para economizar tokens)
  const maxHistoryMessages = Math.min(prompt.maxMessages, 10);

  const whereMessages: any = { ticketId: ticket.id };
  if (ticket.sessionStartedAt) {
    whereMessages.createdAt = { [Op.gte]: ticket.sessionStartedAt };
  }

  const messages = await Message.findAll({
    where: whereMessages,
    order: [["createdAt", "DESC"]],
    limit: maxHistoryMessages
  });

  // Buscar filas disponíveis para permitir que a IA escolha
  const availableQueues = await ListQueuesService({ companyId: ticket.companyId });
  const queuesList = availableQueues.map(q => `- ${q.name} (ID: ${q.id})`).join('\n');

  // Buscar tags disponíveis se canChangeTag estiver habilitado
  let tagsList = '';
  let availableTags: Tag[] = [];
  if (prompt.canChangeTag) {
    availableTags = await Tag.findAll({ where: { companyId: ticket.companyId } });
    tagsList = availableTags.map(t => `- ${t.name} (ID: ${t.id})`).join('\n');
  }

  let availableUsers: User[] = await User.findAll({
    where: { companyId: ticket.companyId },
    attributes: ["id", "name"]
  });
  const rememberPeople = (people: { name?: string; engine_user_id?: number | null }[]) => {
    for (const person of people || []) {
      const id = Number(person.engine_user_id);
      const name = (person.name || "").trim();
      if (!id || !name || availableUsers.some(user => user.id === id)) continue;
      availableUsers.push({ id, name } as User);
    }
  };
  const usersList = availableUsers.map(user => `- ${user.name} (ID: ${user.id})`).join("\n");

  // Prompt do sistema otimizado e mais completo (igual ao Gemini)
  const contactName = sanitizeName(contact.name || "Amigo(a)");
  const promptSystem =
    `Você é um assistente de atendimento. O nome do CLIENTE que você está atendendo é: ${contactName}. Use este nome ao se dirigir ao cliente nas suas respostas.\n${prompt.prompt}` +
    buildPromptActionFormattingInstructions(prompt, queuesList, tagsList, usersList) +
    `\n\nCOMO RESPONDER NO WHATSAPP:
- Continue o histórico. Cumprimente só se esta for a primeira resposta sua.
- Responda à última fala do cliente, em frases completas.
- Não repita a saudação, não mostre raciocínio e não envie JSON, chaves ou marcadores de ação.
- Não escreva seu nome no início. A assinatura é colocada automaticamente.
- Não mencione número de ticket, ID interno nem o título da fonte.
- Não escreva mensagem interna na resposta. Para transferir, use só o formato de ação.
- Fale só sobre o atendimento desta pessoa.
- Nunca informe outros clientes, empresas, chamados, atendimentos abertos, agenda interna ou dados da operação.
- Se pedirem essa lista, diga que não pode passar informação de outras pessoas e pergunte como ajudar no problema dela.
${TRANSFER_RULES}`;

  const historyText = [...messages].reverse()
    .map(message => `${message.fromMe ? "Atendente" : "Cliente"}: ${message.body || ""}`)
    .join("\n");
  const noticeBlock = await temporaryNoticeBlock(ticket.companyId, prompt.id);


  let messagesOpenAi: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];

  const customerImage = await readCustomerImage(msg, mediaSent, publicFolder);
  const canReadImage = !!customerImage && (prompt.provider || "").toLowerCase() === "gemini";
  const imageCaption = (bodyMessage || "").trim();
  const imageUserText = imageCaption
    ? `O cliente enviou uma imagem com a legenda: ${imageCaption}. Descreva só o que estiver visível e continue o atendimento.`
    : "O cliente enviou uma imagem. Descreva só o que estiver visível e continue o atendimento.";
  const imageRules = canReadImage
    ? "\n- Nesta mensagem há uma imagem do cliente. Use apenas o que estiver visível. Se mostrar um problema técnico, descreva o que aparece. Se ainda faltar o relato, pergunte e espere a próxima mensagem."
    : "";

  if (
    msg.message?.conversation ||
    msg.message?.extendedTextMessage?.text ||
    canReadImage ||
    (isCustomerImage && imageCaption)
  ) {
    messagesOpenAi = [];
    const userText = canReadImage ? imageUserText : imageCaption || bodyMessage || "";
    const textContext = await loadAgentContext(prompt, userText, historyText, "customer");
    rememberPeople(textContext.technicians);
    messagesOpenAi.push({ role: "system", content: promptSystem + imageRules + formatAgentContext(textContext) + noticeBlock });
    messagesOpenAi.push(
      ...conversationTurns([...messages].reverse(), userText)
    );

    const max_tokens = (prompt.provider || "").toLowerCase() === "gemini"
      ? completionTokenBudget(prompt.provider, prompt.maxTokens, messagesOpenAi)
      : Math.min(
          Math.max(prompt.maxTokens, 512),
          Math.max(64, getLmStudioContextWindowTokens() - Math.ceil(JSON.stringify(messagesOpenAi).length / 3.2) - 128)
        );

    let response = await providerForChat.chat(messagesOpenAi as any, {
      model: prompt.model || getLmStudioDefaultModel(),
      maxTokens: max_tokens,
      temperature: prompt.temperature,
      ...(canReadImage && customerImage ? { image: customerImage } : {})
    });

    const sendWhatsAppToCustomer = async (text: string): Promise<void> => {
      const signed = signAgentMessage(text, prompt.name);
      if (!signed) return;
      const sentMessage = await wbot.sendMessage(msg.key.remoteJid!, { text: signed });
      await verifyMessage(sentMessage!, ticket, contact);
    };

    const { cleanedResponse: rawCleanedResponse } = await processPromptAiReplyActions({
      response: response || "",
      prompt,
      ticket,
      contact,
      availableQueues,
      availableTags,
      availableUsers,
      execute: true,
      channel: "whatsapp",
      sendWhatsAppToCustomer,
      knowledge: {
        hasEvidence: !!textContext.has_evidence,
        userText,
        draft: textContext.draft,
        sources: textContext.sources
      }
    });
    const cleanedResponse = sanitizeCustomerReply(rawCleanedResponse);

    if (cleanedResponse.trim()) {
      // Verificar se mensagem duplicada antes de enviar
      const recentMessage = await Message.findOne({
        where: {
          ticketId: ticket.id,
          fromMe: true
        },
        order: [["createdAt", "DESC"]]
      });

      if (recentMessage) {
        const timeDiff = Date.now() - new Date(recentMessage.createdAt).getTime();
        const isRecent = timeDiff < 30000; // 30 segundos
        const normalizedRecent = recentMessage.body?.trim().toLowerCase().replace(/\u200e/g, "").trim() || "";
        const normalizedResponse = cleanedResponse.trim().toLowerCase().replace(/\u200e/g, "").trim();
        const isIdentical = normalizedRecent === normalizedResponse;
        
        if (isRecent && isIdentical) {
          logger.warn(`Mensagem duplicada detectada (OpenAI), não enviando. Ticket: ${ticket.id}, TimeDiff: ${timeDiff}ms, Conteúdo: ${normalizedResponse.substring(0, 50)}...`);
          // Remover lock antes de retornar
          openAiProcessingLocks.delete(lockKey);
          return;
        }
      }

      for (const part of splitHumanWhatsAppMessages(cleanedResponse)) {
        const signed = signAgentMessage(part, prompt.name);
        if (!signed) continue;
        await sleepMs(
          calculateHumanDelayMs(
            part,
            prompt.responseDelayMinSeconds ?? 2,
            prompt.responseDelayMaxSeconds ?? 12
          )
        );
        const sentMessage = await wbot.sendMessage(msg.key.remoteJid!, {
          text: signed
        });
        await verifyMessage(sentMessage!, ticket, contact);
      }
    }

    // Remover lock após processamento bem-sucedido
    openAiProcessingLocks.delete(lockKey);
    logger.debug(`Lock removido (OpenAI): ${lockKey}`);

  } else if (msg.message?.audioMessage) {
    const mediaUrl = mediaSent!.mediaUrl!.split("/").pop();
    const file = fs.createReadStream(`${publicFolder}/${mediaUrl}`) as any;
    const txRes = await getTranscriptionOpenAIClient().createTranscription(
      file,
      "whisper-1",
      undefined,
      "text",
      undefined,
      undefined
    );
    const transcriptionText =
      typeof txRes === "string"
        ? txRes
        : (txRes as any)?.text ?? (txRes as any)?.data?.text ?? "";

    messagesOpenAi = [];
    const audioContext = await loadAgentContext(prompt, transcriptionText || "", historyText, "customer");
    rememberPeople(audioContext.technicians);
    messagesOpenAi.push({ role: "system", content: promptSystem + formatAgentContext(audioContext) + noticeBlock });
    messagesOpenAi.push(...conversationTurns([...messages].reverse(), transcriptionText || ""));

    const max_tokens_audio = (prompt.provider || "").toLowerCase() === "gemini"
      ? completionTokenBudget(prompt.provider, prompt.maxTokens, messagesOpenAi)
      : Math.min(
          Math.max(prompt.maxTokens, 768),
          Math.max(64, getLmStudioContextWindowTokens() - Math.ceil(JSON.stringify(messagesOpenAi).length / 3.2) - 128)
        );

    let response = await providerForChat.chat(messagesOpenAi as any, {
      model: prompt.model || getLmStudioDefaultModel(),
      maxTokens: max_tokens_audio,
      temperature: prompt.temperature
    });

    const sendWhatsAppAudio = async (text: string): Promise<void> => {
      const signed = signAgentMessage(text, prompt.name);
      if (!signed) return;
      const sentMessage = await wbot.sendMessage(msg.key.remoteJid!, { text: signed });
      await verifyMessage(sentMessage!, ticket, contact);
    };

    const { cleanedResponse: rawAudioResponse } = await processPromptAiReplyActions({
      response: response || "",
      prompt,
      ticket,
      contact,
      availableQueues,
      availableTags,
      availableUsers,
      execute: true,
      channel: "whatsapp",
      sendWhatsAppToCustomer: sendWhatsAppAudio,
      knowledge: {
        hasEvidence: !!audioContext.has_evidence,
        userText: transcriptionText || "",
        draft: audioContext.draft,
        sources: audioContext.sources
      }
    });
    const cleanedAudioResponse = sanitizeCustomerReply(rawAudioResponse);

    if (cleanedAudioResponse.trim()) {
      // Verificar se mensagem duplicada antes de enviar (áudio)
      const recentMessage = await Message.findOne({
        where: {
          ticketId: ticket.id,
          fromMe: true
        },
        order: [["createdAt", "DESC"]]
      });

      if (recentMessage) {
        const timeDiff = Date.now() - new Date(recentMessage.createdAt).getTime();
        const isRecent = timeDiff < 30000; // 30 segundos
        const normalizedRecent = recentMessage.body?.trim().toLowerCase().replace(/\u200e/g, "").trim() || "";
        const normalizedResponse = cleanedAudioResponse.trim().toLowerCase().replace(/\u200e/g, "").trim();
        const isIdentical = normalizedRecent === normalizedResponse;
        
        if (isRecent && isIdentical) {
          logger.warn(`Mensagem duplicada detectada (OpenAI - áudio), não enviando. Ticket: ${ticket.id}, TimeDiff: ${timeDiff}ms`);
          // Remover lock antes de retornar
          openAiProcessingLocks.delete(lockKey);
          return;
        }
      }
      for (const part of splitHumanWhatsAppMessages(cleanedAudioResponse)) {
        const signed = signAgentMessage(part, prompt.name);
        if (!signed) continue;
        await sleepMs(
          calculateHumanDelayMs(
            part,
            prompt.responseDelayMinSeconds ?? 2,
            prompt.responseDelayMaxSeconds ?? 12
          )
        );
        const sentMessage = await wbot.sendMessage(msg.key.remoteJid!, {
          text: signed
        });
        await verifyMessage(sentMessage!, ticket, contact);
      }
    }
    
    // Remover lock após processamento de áudio
    openAiProcessingLocks.delete(lockKey);
    logger.debug(`Lock removido (OpenAI - áudio): ${lockKey}`);
  }
  
  if (isCustomerImage && !canReadImage && !imageCaption && msg.key.remoteJid) {
    const signed = signAgentMessage(
      customerImage
        ? "Recebi a imagem, mas não consigo interpretá-la neste atendimento. Pode descrever o que aparece?"
        : "Recebi a imagem, mas não consegui abri-la. Pode descrever o que aparece?",
      prompt.name
    );
    if (signed) {
      await sleepMs(
        calculateHumanDelayMs(
          signed,
          prompt.responseDelayMinSeconds ?? 2,
          prompt.responseDelayMaxSeconds ?? 12
        )
      );
      const sentMessage = await wbot.sendMessage(msg.key.remoteJid, { text: signed });
      await verifyMessage(sentMessage!, ticket, contact);
    }
  }

  // Remover lock após processamento completo (caso não tenha sido removido antes)
  if (openAiProcessingLocks.has(lockKey)) {
    openAiProcessingLocks.delete(lockKey);
    logger.debug(`Lock removido (OpenAI - final): ${lockKey}`);
  }
  
  messagesOpenAi = [];
};

export const transferQueue = async (
  queueId: number,
  ticket: Ticket,
  contact: Contact
): Promise<void> => {
  await UpdateTicketService({
    ticketData: { queueId: queueId },
    ticketId: ticket.id,
    companyId: ticket.companyId
  });
};

const reopenClosedConversation = async (ticket: Ticket, io: ReturnType<typeof getIO>) => {
  const live = await Ticket.findOne({
    where: {
      contactId: ticket.contactId,
      companyId: ticket.companyId,
      whatsappId: ticket.whatsappId,
      status: { [Op.in]: ["open", "pending", "rating"] }
    },
    order: [["id", "DESC"]]
  });
  if (live) {
    return;
  }

  logger.info({
    msg: "wbotMessageListener: conversa fechada — criando ticket novo (não reabre)",
    closedTicketId: ticket.id,
    contactId: ticket.contactId
  });

  let created: Ticket;
  try {
    created = await Ticket.create({
      contactId: ticket.contactId,
      status: ticket.isGroup ? "open" : "pending",
      isGroup: !!ticket.isGroup,
      unreadMessages: ticket.unreadMessages || 1,
      whatsappId: ticket.whatsappId,
      companyId: ticket.companyId,
      integrationId: null,
      promptId: null,
      useIntegration: false
    });
  } catch (err) {
    logger.warn({
      msg: "wbotMessageListener: já existe ticket aberto/pendente para o contato — não reabre o fechado",
      closedTicketId: ticket.id,
      err: (err as Error)?.message
    });
    return;
  }

  await FindOrCreateATicketTrakingService({
    ticketId: created.id,
    companyId: created.companyId,
    whatsappId: created.whatsappId,
    userId: null
  });

  await created.reload({
    include: [
      {
        model: Queue,
        as: "queue",
        include: [{ model: Prompt, as: "prompt" }]
      },
      { model: User, as: "user" },
      { model: Contact, as: "contact" }
    ]
  });

  io.to(`company-${created.companyId}-${created.status}`)
    .to(`company-${created.companyId}-notification`)
    .emit(`company-${created.companyId}-ticket`, {
      action: "create",
      ticket: created,
      ticketId: created.id
    });
};

export const verifyMediaMessage = async (
  msg: proto.IWebMessageInfo,
  ticket: Ticket,
  contact: Contact,
  ticketTraking: TicketTraking = null,
  isForwarded: boolean = false,
  isPrivate: boolean = false,
  wbot: Session = null
): Promise<Message> => {
  const io = getIO();
  const quotedMsg = await verifyQuotedMessage(msg);
  const media = await downloadMedia(msg);

  if (!media) {
    throw new Error("ERR_WAPP_DOWNLOAD_MEDIA");
  }

  if (!media.filename) {
    const ext = mimeExtension(media.mimetype);
    media.filename = `${new Date().getTime()}.${ext}`;
  }

  try {
    // Converter Buffer para Uint8Array se necessário para compatibilidade com tipos
    const dataBuffer = Buffer.isBuffer(media.data)
      ? new Uint8Array(media.data)
      : Buffer.from(media.data as string, 'base64');

    await writeFileAsync(
      join(__dirname, "..", "..", "..", "public", media.filename),
      dataBuffer as any
    );
  } catch (err) {
    Sentry.captureException(err);
    logger.error(err);
  }

  const body = getBodyMessage(msg);

  const hasCap = hasCaption(body, media.filename);
  const bodyMessage = body ? hasCap ? formatBody(body, ticket.contact) : "-" : "-";

  // Garantir ACK inicial correto para mensagens de mídia
  let initialAck = msg.status;
  if (initialAck === undefined || initialAck === null) {
    initialAck = msg.key.fromMe ? 1 : 0;
  }
  
  // Para mensagens enviadas em grupos, sempre marcar como enviada (ACK = 1)
  // pois o WhatsApp não retorna confirmações de entrega/visualização para grupos
  if (msg.key.fromMe && ticket.isGroup) {
    initialAck = 1;
    logger.debug('ACK forçado para 1 (enviada) - mensagem de mídia em grupo na criação', {
      messageId: msg.key.id,
      ticketId: ticket.id
    });
  }

  const messageData = {
    id: msg.key.id,
    ticketId: ticket.id,
    contactId: msg.key.fromMe ? undefined : contact.id,
    body: bodyMessage,
    fromMe: msg.key.fromMe,
    read: msg.key.fromMe,
    mediaUrl: media.filename,
    mediaType: media.mimetype.split("/")[0],
    quotedMsgId: quotedMsg?.id,
    ack: initialAck,
    remoteJid: msg.key.remoteJid,
    participant: msg.key.participant,
    dataJson: JSON.stringify(msg),
    ticketTrakingId: ticketTraking?.id,
    createdAt: getMessageCreatedAt(msg)
  };

  logger.debug('💾 Salvando mensagem de mídia:', {
    messageId: messageData.id,
    ticketId: messageData.ticketId,
    fromMe: messageData.fromMe,
    initialAck: messageData.ack,
    mediaType: messageData.mediaType
  });

  await ticket.update({
    lastMessage: body || "Arquivo de mídia"
  });

  let newMessage: Message;
  try {
    newMessage = await CreateMessageService({
      messageData,
      companyId: ticket.companyId
    });
  } catch (error) {
    logger.error({
      msg: "verifyMediaMessage: Falha crítica ao salvar mensagem de mídia no banco",
      messageId: messageData.id,
      ticketId: ticket.id,
      companyId: ticket.companyId,
      error: error?.message || error
    });
    Sentry.captureException(error, {
      tags: {
        service: "verifyMediaMessage",
        messageId: messageData.id,
        ticketId: ticket.id
      }
    });
    // Re-lançar o erro para que o chamador saiba que a mensagem não foi salva
    throw error;
  }

  if (!msg.key.fromMe) {
    await ticket.reload({
      attributes: ["id", "status", "queueId", "companyId", "whatsappId", "userId"]
    });
  }

  // Verificar se é uma resposta de avaliação ANTES de reabrir o ticket
  if (!msg.key.fromMe && ticket.status === "rating") {
    // Buscar ticketTraking para verificar se há avaliação pendente
    const ticketTraking = await FindOrCreateATicketTrakingService({
      ticketId: ticket.id,
      companyId: ticket.companyId,
      whatsappId: ticket.whatsappId
    });

    const vr = ticketTraking ? verifyRating(ticketTraking) : false;
    const bodyMessage = body?.trim() || "";
    const ratingMatch = bodyMessage.match(/^[1-3]$/);

    if (ticketTraking && vr) {
      if (ratingMatch) {
        await handleRating(parseFloat(ratingMatch[0]), ticket, ticketTraking);
        return newMessage; // Não reabrir o ticket, apenas processar a avaliação
      }
    }

    // Se não for avaliação, reabrir o ticket normalmente
    await ticket.update({ status: "pending" });
    await ticket.reload({
      include: [
        {
          model: Queue,
          as: "queue",
          include: [
            { model: Prompt, as: "prompt" }
          ]
        },
        { model: User, as: "user" },
        { model: Contact, as: "contact" }
      ]
    });

    io.to(`company-${ticket.companyId}-rating`)
      .to(`queue-${ticket.queueId}-rating`)
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "delete",
        ticket,
        ticketId: ticket.id
      });

    io.to(`company-${ticket.companyId}-${ticket.status}`)
      .to(`queue-${ticket.queueId}-${ticket.status}`)
      .to(ticket.id.toString())
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "update",
        ticket,
        ticketId: ticket.id
      });
  }

  if (
    !msg.key.fromMe &&
    ticket.status === "closed" &&
    !isAutomatedInboundMessage(getBodyMessage(msg))
  ) {
    await reopenClosedConversation(ticket, io);
  }

  return newMessage;
};

export type VerifyMessageOptions = {
  /** Body original do envio (ex.: do job). Quando fromMe, usar este em vez do echo do WA para o frontend fazer match com a mensagem otimista. */
  originalBody?: string;
};

export const verifyMessage = async (
  msg: proto.IWebMessageInfo,
  ticket: Ticket,
  contact: Contact,
  options?: VerifyMessageOptions
) => {
  const io = getIO();
  // Só buscar mensagem citada quando houver referência (evita query desnecessária)
  const quotedMsg = getQuotedMessageId(msg) ? await verifyQuotedMessage(msg) : null;
  const bodyFromMsg = getBodyMessage(msg);
  // Para mensagens fromMe, preferir body original (ex. do job) para o frontend substituir a otimista corretamente
  const bodyRaw =
    msg.key.fromMe && options?.originalBody != null && String(options.originalBody).trim() !== ""
      ? options.originalBody
      : bodyFromMsg;
  /** Evita NULL no banco quando o WA não descriptografa (ex. grupo sem sessão / skmsg) ou tipo desconhecido */
  const body = normalizeMessageBodyForDb(bodyRaw);
  const isEdited = getTypeMessage(msg) == "editedMessage";

  // Garantir ACK inicial correto
  // Se msg.status for undefined, usar valor padrão baseado em fromMe
  let initialAck = msg.status;
  if (initialAck === undefined || initialAck === null) {
    // fromMe: começa em 1 (pendente/enviando)
    // !fromMe: começa em 0 (recebida)
    initialAck = msg.key.fromMe ? 1 : 0;
  }
  
  // Para mensagens enviadas em grupos, sempre marcar como enviada (ACK = 1)
  // pois o WhatsApp não retorna confirmações de entrega/visualização para grupos
  if (msg.key.fromMe && ticket.isGroup) {
    initialAck = 1;
    logger.debug('ACK forçado para 1 (enviada) - mensagem em grupo na criação', {
      messageId: msg.key.id,
      ticketId: ticket.id
    });
  }

  // Normalizar id para string (Baileys pode retornar Buffer); evita ACK não encontrar a mensagem no banco
  const rawId = isEdited
    ? msg?.message?.editedMessage?.message?.protocolMessage?.key?.id
    : msg.key.id;
  const normalizedId = rawId != null ? String(rawId) : (msg.key?.id != null ? String(msg.key.id) : undefined);
  if (!normalizedId) return;
  const messageData = {
    id: normalizedId,
    ticketId: ticket.id,
    contactId: msg.key.fromMe ? undefined : contact.id,
    body,
    fromMe: msg.key.fromMe,
    mediaType: getTypeMessage(msg),
    read: msg.key.fromMe,
    quotedMsgId: quotedMsg?.id,
    ack: initialAck,
    remoteJid: msg.key.remoteJid,
    participant: msg.key.participant,
    dataJson: JSON.stringify(msg),
    isEdited: isEdited,
    createdAt: getMessageCreatedAt(msg)
  };

  logger.debug('💾 Salvando mensagem:', {
    messageId: messageData.id,
    ticketId: messageData.ticketId,
    fromMe: messageData.fromMe,
    initialAck: messageData.ack,
    remoteJid: messageData.remoteJid,
    participant: messageData.participant
  });

  await ticket.update({
    lastMessage: body,
    fromMe: msg.key.fromMe ?? false
  });

  try {
    await CreateMessageService({ messageData, companyId: ticket.companyId });
  } catch (error) {
    logger.error({
      msg: "verifyMessage: Falha crítica ao salvar mensagem no banco",
      messageId: messageData.id,
      ticketId: ticket.id,
      companyId: ticket.companyId,
      error: error?.message || error
    });
    Sentry.captureException(error, {
      tags: {
        service: "verifyMessage",
        messageId: messageData.id,
        ticketId: ticket.id
      }
    });
    // Re-lançar o erro para que o chamador saiba que a mensagem não foi salva
    throw error;
  }

  // Garantir status atual do banco para o fluxo de avaliação (evita instância stale)
  if (!msg.key.fromMe) {
    await ticket.reload({
      attributes: ["id", "status", "queueId", "companyId", "whatsappId", "userId"]
    });
  }

  // Quando o atendente responde (fromMe), emitir atualização do ticket para o frontend
  // atualizar a lista e remover o status "Aguardando resposta"
  if (msg.key.fromMe) {
    await ticket.reload({
      include: [
        { model: Queue, as: "queue", include: [{ model: Prompt, as: "prompt" }] },
        { model: User, as: "user" },
        { model: Contact, as: "contact" }
      ]
    });
    io.to(`company-${ticket.companyId}-${ticket.status}`)
      .to(`queue-${ticket.queueId}-${ticket.status}`)
      .to(ticket.id.toString())
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "update",
        ticket,
        ticketId: ticket.id
      });
  }

  // Verificar se é uma resposta de avaliação ANTES de reabrir o ticket
  if (!msg.key.fromMe && ticket.status === "rating") {
    // Buscar ticketTraking para verificar se há avaliação pendente
    const ticketTraking = await FindOrCreateATicketTrakingService({
      ticketId: ticket.id,
      companyId: ticket.companyId,
      whatsappId: ticket.whatsappId
    });

    // Se for uma resposta de avaliação, processar e não reabrir o ticket
    const vr = ticketTraking ? verifyRating(ticketTraking) : false;
    const bodyMessage = body?.trim() || "";
    const ratingMatch = bodyMessage.match(/^[1-3]$/);

    if (ticketTraking && vr) {
      if (ratingMatch) {
        await handleRating(parseFloat(ratingMatch[0]), ticket, ticketTraking);
        return; // Não reabrir o ticket, apenas processar a avaliação
      }
    }

    // Se não for avaliação, reabrir o ticket normalmente
    await ticket.update({ status: "pending" });
    await ticket.reload({
      include: [
        {
          model: Queue,
          as: "queue",
          include: [
            { model: Prompt, as: "prompt" }
          ]
        },
        { model: User, as: "user" },
        { model: Contact, as: "contact" }
      ]
    });

    io.to(`company-${ticket.companyId}-rating`)
      .to(`queue-${ticket.queueId}-rating`)
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "delete",
        ticket,
        ticketId: ticket.id
      });

    io.to(`company-${ticket.companyId}-${ticket.status}`)
      .to(`queue-${ticket.queueId}-${ticket.status}`)
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "update",
        ticket,
        ticketId: ticket.id
      });
  }

  if (
    !msg.key.fromMe &&
    ticket.status === "closed" &&
    !isAutomatedInboundMessage(getBodyMessage(msg))
  ) {
    await reopenClosedConversation(ticket, io);
  }
};

const isValidMsg = (msg: proto.IWebMessageInfo): boolean => {
  if (msg.key.remoteJid === "status@broadcast") return false;
  try {
    const msgType = getTypeMessage(msg);
    if (!msgType) {
      // Log para debug quando msgType é null/undefined
      logger.warn(`isValidMsg: msgType é null/undefined para mensagem ${msg.key.id}`);
      return false; // Retorna false explicitamente ao invés de undefined
    }

    const ifType =
      msgType === "conversation" ||
      msgType === "extendedTextMessage" ||
      msgType === "editedMessage" ||
      msgType === "audioMessage" ||
      msgType === "videoMessage" ||
      msgType === "imageMessage" ||
      msgType === "documentMessage" ||
      msgType === "documentWithCaptionMessage" ||
      msgType === "stickerMessage" ||
      msgType === "buttonsResponseMessage" ||
      msgType === "buttonsMessage" ||
      msgType === "messageContextInfo" ||
      msgType === "locationMessage" ||
      msgType === "liveLocationMessage" ||
      msgType === "contactMessage" ||
      msgType === "voiceMessage" ||
      msgType === "mediaMessage" ||
      msgType === "contactsArrayMessage" ||
      msgType === "reactionMessage" ||
      msgType === "ephemeralMessage" ||
      msgType === "protocolMessage" ||
      msgType === "listResponseMessage" ||
      msgType === "listMessage" ||
      msgType === "viewOnceMessage";

    if (!ifType) {
      logger.warn(`#### Nao achou o type em isValidMsg: ${msgType}
${JSON.stringify(msg?.message)}`);
      Sentry.setExtra("Mensagem", { BodyMsg: msg.message, msg, msgType });
      Sentry.captureException(new Error("Novo Tipo de Mensagem em isValidMsg"));
    }

    return !!ifType;
  } catch (error) {
    Sentry.setExtra("Error isValidMsg", { msg });
    Sentry.captureException(error);
  }
};

const Push = (msg: proto.IWebMessageInfo) => {
  return msg.pushName;
};

const verifyQueue = async (
  wbot: Session,
  msg: proto.IWebMessageInfo,
  ticket: Ticket,
  contact: Contact,
  mediaSent?: Message | undefined
) => {

  const companyId = ticket.companyId;

  if (!(await isSectorMenuEnabled(companyId))) {
    return;
  }

  const whatsappConn = await ShowWhatsAppService(wbot.id!, ticket.companyId);
  // Sem fila, o agente da conexão escolhe o setor. Com fila, o menu da fila segue.
  if (whatsappConn.promptId && !ticket.userId && !ticket.queueId) {
    return;
  }
  const { queues, greetingMessage, maxUseBotQueues, timeUseBotQueues } =
    whatsappConn;

  if (hasOpenedComputicketChamado(ticket)) {
    logger.info({
      msg: "verifyQueue: chamado já aberto neste ticket — menu de setor não enviado",
      ticketId: ticket.id
    });
    return;
  }

  if (hasWelcomeFlow(whatsappConn)) {
    logger.info({
      msg: "verifyQueue: fluxo de boas-vindas na conexão — menu de setor não enviado",
      ticketId: ticket.id,
      whatsappId: whatsappConn.id,
      flowIdWelcome: whatsappConn.flowIdWelcome
    });
    return;
  }

  if (queues.length === 1) {
    const sendGreetingMessageOneQueues = await Setting.findOne({
      where: {
        key: "sendGreetingMessageOneQueues",
        companyId: ticket.companyId
      }
    });

    if (
      !ticket.isGroup &&
      greetingMessage.length > 1 &&
      sendGreetingMessageOneQueues?.value === "enabled" &&
      (await shouldSendConnectionGreeting(ticket))
    ) {
      const body = formatBody(`${greetingMessage}`, contact);

      if (body.trim().replace(/\u200e/g, '').length > 0) {
        // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
        const chatJid = getChatJid(ticket);
        const sentMsg = await wbot.sendMessage(
          chatJid,
          {
            text: body
          }
        );
        if (sentMsg) await verifyMessage(sentMsg, ticket, contact);
      }
    }

    const firstQueue = head(queues);
    let chatbot = false;
    if (firstQueue?.options) {
      chatbot = firstQueue.options.length > 0;
    }

    //inicia integração dialogflow/n8n
    if (
      !msg.key.fromMe &&
      !ticket.isGroup &&
      !isNil(queues[0]?.integrationId)
    ) {
      const integrations = await ShowQueueIntegrationService(
        queues[0].integrationId,
        companyId
      );

      await handleMessageIntegration(
        msg,
        wbot,
        integrations,
        ticket,
        companyId
      );

      await ticket.update({
        useIntegration: true,
        integrationId: integrations.id
      });
      // return;
    }
    //inicia integração openai/gemini
    if (!msg.key.fromMe && !ticket.isGroup && !isNil(queues[0]?.promptId)) {
      // Buscar prompt para verificar provider
      try {
        const prompt = await ShowPromptService({
          promptId: queues[0].promptId,
          companyId: ticket.companyId
        });

        // Debounce: cancelar processamento anterior se nova mensagem chegar muito rapidamente
        const debounceKey = ticket.id;
        if (aiProcessingDebounces.has(debounceKey)) {
          clearTimeout(aiProcessingDebounces.get(debounceKey)!);
          aiProcessingDebounces.delete(debounceKey);
          logger.debug(`Debounce: cancelando processamento anterior para ticket ${ticket.id}`);
        }

        // Agendar processamento com debounce de 500ms
        const processAI = async () => {
          try {
            await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
            await ticket.update({
              useIntegration: true,
              promptId: queues[0]?.promptId
            });
          } finally {
            aiProcessingDebounces.delete(debounceKey);
          }
        };

        const debounceTimeout = setTimeout(processAI, 500);
        aiProcessingDebounces.set(debounceKey, debounceTimeout);
      } catch (err) {
        // Se não encontrar prompt, tentar OpenAI por compatibilidade
        await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
        await ticket.update({
          useIntegration: true,
          promptId: queues[0]?.promptId
        });
      }
      // return;
    }

    await UpdateTicketService({
      ticketData: { queueId: firstQueue.id, chatbot, status: "pending" },
      ticketId: ticket.id,
      companyId: ticket.companyId
    });

    return;
  }

  const selectedOption = getBodyMessage(msg);
  const choosenQueue = queues[+selectedOption - 1];

  const buttonActive = await Setting.findOne({
    where: {
      key: "chatBotType",
      companyId
    }
  });

  const botText = async () => {
    let options = "";

    queues.forEach((queue, index) => {
      options += `*[ ${index + 1} ]* - ${queue.name}\n`;
    });

    const textMessage = {
      text: formatBody(`\u200e${greetingMessage}\n\n${options}`, contact)
    };

    // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
    const chatJid = getChatJid(ticket);
    const sendMsg = await wbot.sendMessage(
      chatJid,
      textMessage
    );

    await verifyMessage(sendMsg, ticket, ticket.contact);
  };

  if (choosenQueue) {
    let chatbot = false;
    if (choosenQueue?.options) {
      chatbot = choosenQueue.options.length > 0;
    }

    await UpdateTicketService({
      ticketData: { queueId: choosenQueue.id, chatbot },
      ticketId: ticket.id,
      companyId: ticket.companyId
    });

    /* Tratamento para envio de mensagem quando a fila está fora do expediente */
    if (choosenQueue.options.length === 0) {
      const queue = await Queue.findByPk(choosenQueue.id);
      const { schedules }: any = queue;
      const now = moment();
      const weekday = now.format("dddd").toLowerCase();
      let schedule;
      if (Array.isArray(schedules) && schedules.length > 0) {
        schedule = schedules.find(
          s =>
            s.weekdayEn === weekday &&
            s.startTime !== "" &&
            s.startTime !== null &&
            s.endTime !== "" &&
            s.endTime !== null
        );
      }

      if (
        queue.outOfHoursMessage !== null &&
        queue.outOfHoursMessage !== "" &&
        !isNil(schedule)
      ) {
        const startTime = moment(schedule.startTime, "HH:mm");
        const endTime = moment(schedule.endTime, "HH:mm");

        if (now.isBefore(startTime) || now.isAfter(endTime)) {
          const body = formatBody(
            `\u200e ${queue.outOfHoursMessage}\n\n*[ # ]* - Voltar ao Menu Principal`,
            ticket.contact
          );

          if (
            queue.outOfHoursMessage &&
            queue.outOfHoursMessage.trim().length > 0 &&
            (await shouldSendOutOfHoursMessage(ticket))
          ) {
            // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
            const chatJid = getChatJid(ticket);
            const sentMessage = await wbot.sendMessage(
              chatJid,
              {
                text: body
              }
            );
            await verifyMessage(sentMessage, ticket, contact);
          }


          await UpdateTicketService({
            ticketData: { queueId: null, chatbot },
            ticketId: ticket.id,
            companyId: ticket.companyId
          });
          return;
        }
      }

      //inicia integração dialogflow/n8n
      if (!msg.key.fromMe && !ticket.isGroup && choosenQueue.integrationId) {
        const integrations = await ShowQueueIntegrationService(
          choosenQueue.integrationId,
          companyId
        );

        await handleMessageIntegration(
          msg,
          wbot,
          integrations,
          ticket,
          companyId
        );

        await ticket.update({
          useIntegration: true,
          integrationId: integrations.id
        });
        // return;
      }

      //inicia integração openai/gemini
      if (
        !msg.key.fromMe &&
        !ticket.isGroup &&
        !isNil(choosenQueue?.promptId)
      ) {
        // Buscar prompt para verificar provider
        try {
          const prompt = await ShowPromptService({
            promptId: choosenQueue.promptId,
            companyId: ticket.companyId
          });

          // Debounce: cancelar processamento anterior se nova mensagem chegar muito rapidamente
          const debounceKey = ticket.id;
          if (aiProcessingDebounces.has(debounceKey)) {
            clearTimeout(aiProcessingDebounces.get(debounceKey)!);
            aiProcessingDebounces.delete(debounceKey);
            logger.debug(`Debounce: cancelando processamento anterior para ticket ${ticket.id}`);
          }

          // Agendar processamento com debounce de 500ms
          const processAI = async () => {
            try {
              await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
              await ticket.update({
                useIntegration: true,
                promptId: choosenQueue?.promptId
              });
            } finally {
              aiProcessingDebounces.delete(debounceKey);
            }
          };

          const debounceTimeout = setTimeout(processAI, 500);
          aiProcessingDebounces.set(debounceKey, debounceTimeout);
        } catch (err) {
          // Se não encontrar prompt, tentar OpenAI por compatibilidade
          await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
          await ticket.update({
            useIntegration: true,
            promptId: choosenQueue?.promptId
          });
        }
        // return;
      }

      const body = formatBody(
        `\u200e${choosenQueue.greetingMessage}`,
        ticket.contact
      );
      if (choosenQueue.greetingMessage) {
        // CORREÇÃO: Usar getChatJid para obter o destino correto do chat
        const chatJid = getChatJid(ticket);
        const sentMessage = await wbot.sendMessage(
          chatJid,
          {
            text: body
          }
        );
        await verifyMessage(sentMessage, ticket, contact);
      }
    }
  } else {
    const requestedMenu = selectedOption === "#";
    const ticketTraking = await FindOrCreateATicketTrakingService({
      ticketId: ticket.id,
      companyId
    });

    if (
      shouldSuppressRepeatedMenu({
        requestedMenu,
        amountUsedBotQueues: ticket.amountUsedBotQueues || 0,
        maxUseBotQueues: Number(maxUseBotQueues) || 0,
        chatbotAt: ticketTraking.chatbotAt,
        now: new Date(),
        timeUseBotQueuesMinutes: Number(timeUseBotQueues) || 0
      })
    ) {
      return;
    }

    const sendTextMenu = !buttonActive || buttonActive.value === "text";
    if (!sendTextMenu) return;

    if (!requestedMenu && !(await tryClaimConnectionGreeting(ticket))) {
      return;
    }

    await botText();
    await ticket.update({
      amountUsedBotQueues: Number(ticket.amountUsedBotQueues || 0) + 1,
      ...(requestedMenu ? { lastGreetingSentAt: new Date() } : {})
    });
    await ticketTraking.update({ chatbotAt: new Date() });
  }
};

export const verifyRating = (ticketTraking: TicketTraking) => {
  if (
    ticketTraking &&
    ticketTraking.finishedAt === null &&
    ticketTraking.userId !== null &&
    ticketTraking.ratingAt !== null
  ) {
    return true;
  }
  return false;
};

export const handleRating = async (
  rate: number,
  ticket: Ticket,
  ticketTraking: TicketTraking
) => {
  // Validação defensiva: abortar se rate não for um número inteiro válido.
  // NaN, undefined, Infinity e floats sem parte inteira chegam aqui quando
  // o usuário manda texto livre (ex: "ok", "⭐", string vazia).
  const rateInt = Math.round(rate);
  if (!Number.isFinite(rate) || isNaN(rateInt)) {
    logger.warn({
      msg: "handleRating: valor de avaliação inválido recebido. Abortando sem salvar.",
      rawRate: rate,
      ticketId: ticket.id,
      companyId: ticket.companyId
    });
    return;
  }

  const io = getIO();

  const { complationMessage } = await ShowWhatsAppService(
    ticket.whatsappId,
    ticket.companyId
  );

  // Clamp entre 1 e 3
  const finalRate = Math.min(3, Math.max(1, rateInt));

  // Guarda valores antes de atualizar o ticket (queueId vira null no update)
  const companyId = ticket.companyId;
  const queueId = ticket.queueId;

  await UserRating.create({
    ticketId: ticketTraking.ticketId,
    companyId: ticketTraking.companyId,
    userId: ticketTraking.userId,
    rate: finalRate
  });

  await ticketTraking.update({
    finishedAt: moment().toDate(),
    rated: true
  });

  await ticket.update({
    queueId: null,
    chatbot: null,
    queueOptionId: null,
    userId: null,
    status: "closed"
  });

  io.to(`company-${companyId}-open`)
    .to(`queue-${queueId}-open`)
    .emit(`company-${ticket.companyId}-ticket`, {
      action: "delete",
      ticket,
      ticketId: ticket.id
    });

  io.to(`company-${companyId}-${ticket.status}`)
    .to(`queue-${queueId}-${ticket.status}`)
    .to(ticket.id.toString())
    .emit(`company-${ticket.companyId}-ticket`, {
      action: "update",
      ticket,
      ticketId: ticket.id
    });

  // Enviar mensagem de conclusão do WhatsApp pode falhar (ex: conexão fechada).
  // Nao podemos deixar essa falha impedir a persistencia da avaliacao no banco.
  if (complationMessage) {
    try {
      const body = formatBody(`‎${complationMessage}`, ticket.contact);
      await SendWhatsAppMessage({ body, ticket });
    } catch (err) {
      logger.warn({
        msg: "handleRating: falha ao enviar mensagem de conclusão",
        ticketId: ticket.id,
        companyId,
        whatsappId: ticket.whatsappId,
        error: err?.message || err
      });
    }
  }
};

const handleChartbot = async (
  ticket: Ticket,
  msg: WAMessage,
  wbot: Session,
  dontReadTheFirstQuestion: boolean = false
) => {
  if (hasOpenedComputicketChamado(ticket)) {
    logger.info({
      msg: "handleChartbot: chamado já aberto — menu do bot não enviado",
      ticketId: ticket.id
    });
    return;
  }

  const queue = await Queue.findByPk(ticket.queueId, {
    include: [
      {
        model: QueueOption,
        as: "options",
        where: { parentId: null },
        order: [
          ["option", "ASC"],
          ["createdAt", "ASC"]
        ]
      }
    ]
  });

  const messageBody = getBodyMessage(msg);

  if (messageBody == "#") {
    if (!(await isSectorMenuEnabled(ticket.companyId))) {
      return;
    }
    await ticket.update({ queueOptionId: null, chatbot: false, queueId: null });
    await verifyQueue(wbot, msg, ticket, ticket.contact);
    return;
  }

  // voltar para o menu anterior
  if (!isNil(queue) && !isNil(ticket.queueOptionId) && messageBody == "0") {
    const option = await QueueOption.findByPk(ticket.queueOptionId);
    await ticket.update({ queueOptionId: option?.parentId });

    // escolheu uma opção
  } else if (!isNil(queue) && !isNil(ticket.queueOptionId)) {
    const count = await QueueOption.count({
      where: { parentId: ticket.queueOptionId }
    });
    let option: any = {};
    if (count == 1) {
      option = await QueueOption.findOne({
        where: { parentId: ticket.queueOptionId }
      });
    } else {
      option = await QueueOption.findOne({
        where: {
          option: messageBody || "",
          parentId: ticket.queueOptionId
        }
      });
    }
    if (option) {
      await ticket.update({ queueOptionId: option?.id });
    }

    // não linha a primeira pergunta
  } else if (
    !isNil(queue) &&
    isNil(ticket.queueOptionId) &&
    !dontReadTheFirstQuestion
  ) {
    const option = queue?.options.find(o => o.option == messageBody);
    if (option) {
      await ticket.update({ queueOptionId: option?.id });
    }
  }

  await ticket.reload();

  if (!isNil(queue) && isNil(ticket.queueOptionId)) {
    const queueOptions = await QueueOption.findAll({
      where: { queueId: ticket.queueId, parentId: null },
      order: [
        ["option", "ASC"],
        ["createdAt", "ASC"]
      ]
    });

    const companyId = ticket.companyId;

    const buttonActive = await Setting.findOne({
      where: {
        key: "chatBotType",
        companyId
      }
    });

    // const botList = async () => {
    // const sectionsRows = [];

    // queues.forEach((queue, index) => {
    //   sectionsRows.push({
    //     title: queue.name,
    //     rowId: `${index + 1}`
    //   });
    // });

    // const sections = [
    //   {
    //     rows: sectionsRows
    //   }
    // ];

    //   const listMessage = {
    //     text: formatBody(`\u200e${queue.greetingMessage}`, ticket.contact),
    //     buttonText: "Escolha uma opção",
    //     sections
    //   };

    //   const sendMsg = await wbot.sendMessage(
    //     `${ticket.contact.number}@${ticket.isGroup ? "g.us" : "s.whatsapp.net"}`,
    //     listMessage
    //   );

    //   await verifyMessage(sendMsg, ticket, ticket.contact);
    // }

    const botButton = async () => {
      const buttons = [];
      queueOptions.forEach((option, i) => {
        buttons.push({
          buttonId: `${option.option}`,
          buttonText: { displayText: option.title },
          type: 4
        });
      });
      buttons.push({
        buttonId: `#`,
        buttonText: { displayText: "Menu inicial *[ 0 ]* Menu anterior" },
        type: 4
      });

      const buttonMessage = {
        text: formatBody(`\u200e${queue.greetingMessage}`, ticket.contact),
        buttons,
        headerType: 4
      };

      // Usar getChatJid para obter destino correto
      const chatJid = getChatJid(ticket);
      const sendMsg = await wbot.sendMessage(
        chatJid,
        buttonMessage
      );

      await verifyMessage(sendMsg, ticket, ticket.contact);
    };

    const botText = async () => {
      let options = "";

      queueOptions.forEach((option, i) => {
        options += `*[ ${option.option} ]* - ${option.title}\n`;
      });
      //options += `\n*[ 0 ]* - Menu anterior`;
      options += `\n*[ # ]* - Menu inicial`;

      const textMessage = {
        text: formatBody(
          `\u200e${queue.greetingMessage}\n\n${options}`,
          ticket.contact
        )
      };

      // Usar getChatJid para obter destino correto
      const chatJid = getChatJid(ticket);
      const sendMsg = await wbot.sendMessage(
        chatJid,
        textMessage
      );

      await verifyMessage(sendMsg, ticket, ticket.contact);
    };

    // if (buttonActive.value === "list") {
    //   return botList();
    // };

    if (buttonActive.value === "button" && QueueOption.length <= 4) {
      return botButton();
    }

    if (buttonActive.value === "text") {
      return botText();
    }

    if (buttonActive.value === "button" && QueueOption.length > 4) {
      return botText();
    }
  } else if (!isNil(queue) && !isNil(ticket.queueOptionId)) {
    const currentOption = await QueueOption.findByPk(ticket.queueOptionId);
    const queueOptions = await QueueOption.findAll({
      where: { parentId: ticket.queueOptionId },
      order: [
        ["option", "ASC"],
        ["createdAt", "ASC"]
      ]
    });

    if (queueOptions.length > -1) {
      const companyId = ticket.companyId;
      const buttonActive = await Setting.findOne({
        where: {
          key: "chatBotType",
          companyId
        }
      });

      const botList = async () => {
        const sectionsRows = [];

        queueOptions.forEach((option, i) => {
          sectionsRows.push({
            title: option.title,
            rowId: `${option.option}`
          });
        });
        sectionsRows.push({
          title: "Menu inicial *[ 0 ]* Menu anterior",
          rowId: `#`
        });
        const sections = [
          {
            rows: sectionsRows
          }
        ];

        const listMessage = {
          text: formatBody(`\u200e${currentOption.message}`, ticket.contact),
          buttonText: "Escolha uma opção",
          sections
        };

        // Usar getChatJid para obter destino correto
        const chatJid = getChatJid(ticket);
        const sendMsg = await wbot.sendMessage(
          chatJid,
          listMessage
        );

        await verifyMessage(sendMsg, ticket, ticket.contact);
      };

      const botButton = async () => {
        const buttons = [];
        queueOptions.forEach((option, i) => {
          buttons.push({
            buttonId: `${option.option}`,
            buttonText: { displayText: option.title },
            type: 4
          });
        });
        buttons.push({
          buttonId: `#`,
          buttonText: { displayText: "Menu inicial *[ 0 ]* Menu anterior" },
          type: 4
        });

        const buttonMessage = {
          text: formatBody(`\u200e${currentOption.message}`, ticket.contact),
          buttons,
          headerType: 4
        };

        // Usar getChatJid para obter destino correto
        const chatJid = getChatJid(ticket);
        const sendMsg = await wbot.sendMessage(
          chatJid,
          buttonMessage
        );

        await verifyMessage(sendMsg, ticket, ticket.contact);
      };

      const botText = async () => {
        let options = "";

        queueOptions.forEach((option, i) => {
          options += `*[ ${option.option} ]* - ${option.title}\n`;
        });
        options += `\n*[ 0 ]* - Menu anterior`;
        options += `\n*[ # ]* - Menu inicial`;
        const textMessage = {
          text: formatBody(
            `\u200e${currentOption.message}\n\n${options}`,
            ticket.contact
          )
        };

        // Usar getChatJid para obter destino correto
        const chatJid = getChatJid(ticket);
        const sendMsg = await wbot.sendMessage(
          chatJid,
          textMessage
        );

        await verifyMessage(sendMsg, ticket, ticket.contact);
      };

      if (buttonActive.value === "list") {
        return botList();
      }

      if (buttonActive.value === "button" && QueueOption.length <= 4) {
        return botButton();
      }

      if (buttonActive.value === "text") {
        return botText();
      }

      if (buttonActive.value === "button" && QueueOption.length > 4) {
        return botText();
      }
    }
  }
};

const parseIntegrationFlowId = (
  queueIntegration: QueueIntegrations
): number | null => {
  try {
    const raw = queueIntegration?.jsonContent as unknown;
    if (!raw) return null;
    const parsed =
      typeof raw === "string" ? JSON.parse(raw || "{}") : (raw as any);
    const id = Number(parsed?.flowId);
    return Number.isFinite(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
};

const hasWelcomeFlow = (whatsapp?: { flowIdWelcome?: number | null } | null) =>
  Number(whatsapp?.flowIdWelcome) > 0;

const startFlowBuilderForTicket = async (
  flowId: number | null | undefined,
  whatsappId: number,
  ticket: Ticket,
  contact: Contact,
  msg?: proto.IWebMessageInfo
): Promise<boolean> => {
  if (!flowId) {
    return false;
  }

  const flow = await FlowBuilderModel.findOne({
    where: { id: flowId }
  });

  if (!flow?.flow || !(flow.flow as any).nodes?.length) {
    logger.warn({
      msg: "FlowBuilder: fluxo não encontrado ou sem nodes",
      flowId,
      ticketId: ticket.id
    });
    return false;
  }

  const nodes: INodes[] = (flow.flow as any)["nodes"];
  const connections: IConnections[] = (flow.flow as any)["connections"];
  const mountDataContact = {
    number: contact.number,
    name: contact.name,
    email: contact.email
  };

  logger.info({
    msg: "FlowBuilder: iniciando fluxo",
    flowId,
    ticketId: ticket.id,
    whatsappId,
    firstNodeId: nodes[0]?.id
  });

  await ActionsWebhookService(
    whatsappId,
    flowId,
    ticket.companyId,
    nodes,
    connections,
    nodes[0].id,
    null,
    "",
    "",
    null,
    ticket.id,
    mountDataContact,
    msg
  );

  return true;
};

const flowbuilderIntegration = async (
  msg: proto.IWebMessageInfo,
  wbot: Session,
  companyId: number,
  queueIntegration: QueueIntegrations,
  ticket: Ticket,
  contact: Contact,
  isFirstMsg?: Ticket,
  isTranfered?: boolean
): Promise<boolean> => {
  const body = getBodyMessage(msg);

  // 🔍 LOG DETALHADO - INÍCIO
  logger.info('🌊 === FLOWBUILDER INTEGRATION START ===', {
    ticketId: ticket.id,
    contactId: contact.id,
    contactNumber: contact.number,
    whatsappId: wbot.id,
    integrationId: queueIntegration.id,
    integrationName: queueIntegration.name,
    isFirstMsg: !!isFirstMsg,
    isTranfered: !!isTranfered,
    messageBody: body,
    fromMe: msg.key.fromMe,
    ticketStatus: ticket.status,
    ticketUseIntegration: ticket.useIntegration
  });

  // Buscar WhatsApp para verificar flowIdWelcome e flowIdNotPhrase
  const whatsappFlow = await Whatsapp.findByPk(wbot.id);
  logger.info('🔍 Configuração WhatsApp FlowBuilder:', {
    whatsappId: wbot.id,
    flowIdWelcome: whatsappFlow?.flowIdWelcome,
    flowIdNotPhrase: whatsappFlow?.flowIdNotPhrase,
    hasFlowWelcome: !!whatsappFlow?.flowIdWelcome,
    hasFlowNotPhrase: !!whatsappFlow?.flowIdNotPhrase,
    integrationFlowId: parseIntegrationFlowId(queueIntegration)
  });

  /*
  const messageData = {
    wid: msg.key.id,
    ticketId: ticket.id,
    contactId: msg.key.fromMe ? undefined : contact.id,
    body: body,
    fromMe: msg.key.fromMe,
    read: msg.key.fromMe,
    quotedMsgId: quotedMsg?.id,
    ack: Number(String(msg.status).replace('PENDING', '2').replace('NaN', '1')) || 2,
    remoteJid: msg.key.remoteJid,
    participant: msg.key.participant,
    dataJson: JSON.stringify(msg),
    createdAt: new Date(
      Math.floor(getTimestampMessage(msg.messageTimestamp) * 1000)
    ).toISOString(),
    ticketImported: ticket.imported,
  };


  await CreateMessageService({ messageData, companyId: ticket.companyId });

  */

  // Ticket em "rating": o listener principal já persistiu e tratou avaliação em handleMessage.
  // Não executar FlowBuilder sobre o mesmo evento (evita interferir em envios/socket de avaliação).
  if (!msg.key.fromMe) {
    await ticket.reload({ attributes: ["status"] });
    if (ticket.status === "rating") {
      return false;
    }
  }

  if (msg.key.fromMe) {
    return false;
  }

  const whatsapp = await ShowWhatsAppService(wbot.id!, companyId);

  const listPhrase = await FlowCampaignModel.findAll({
    where: {
      whatsappId: whatsapp.id
    }
  });

  const bodyNormalized = (body || "").toLowerCase();
  const matchedCampaign = listPhrase.find(
    item => (item.phrase || "").toLowerCase() === bodyNormalized
  );

  // Campanha por frase tem prioridade
  if (matchedCampaign) {
    const started = await startFlowBuilderForTicket(
      matchedCampaign.flowId,
      whatsapp.id,
      ticket,
      contact,
      msg
    );
    return started;
  }

  // Continuação de fluxo já em andamento (resposta a pergunta / webhook)
  if (ticket.flowWebhook) {
    const webhook = await WebhookModel.findOne({
      where: {
        company_id: ticket.companyId,
        hash_id: ticket.hashFlowId
      }
    });

    if (webhook && webhook.config["details"]) {
      const flow = await FlowBuilderModel.findOne({
        where: {
          id: webhook.config["details"].idFlow
        }
      });
      if (flow && (flow.flow as any)?.nodes?.length) {
        const nodes: INodes[] = (flow.flow as any)["nodes"];
        const connections: IConnections[] = (flow.flow as any)["connections"];

        await ActionsWebhookService(
          whatsapp.id,
          webhook.config["details"].idFlow,
          ticket.companyId,
          nodes,
          connections,
          ticket.lastFlowId,
          ticket.dataWebhook,
          webhook.config["details"],
          ticket.hashFlowId,
          body,
          ticket.id
        );
        return true;
      }
    }

    if (ticket.flowStopped && ticket.lastFlowId) {
      const flow = await FlowBuilderModel.findOne({
        where: {
          id: ticket.flowStopped
        }
      });

      if (flow && (flow.flow as any)?.nodes?.length) {
        const nodes: INodes[] = (flow.flow as any)["nodes"];
        const connections: IConnections[] = (flow.flow as any)["connections"];

        const mountDataContact = {
          number: contact.number,
          name: contact.name,
          email: contact.email
        };

        await ActionsWebhookService(
          whatsapp.id,
          parseInt(ticket.flowStopped, 10),
          ticket.companyId,
          nodes,
          connections,
          ticket.lastFlowId,
          null,
          "",
          "",
          body,
          ticket.id,
          mountDataContact,
          msg
        );
        return true;
      }
    }
  }

  if (hasOpenedComputicketChamado(ticket)) {
    logger.info({
      msg: "FlowBuilder: chamado já aberto neste ticket — fluxo não reiniciado",
      ticketId: ticket.id
    });
    return true;
  }

  // Contato novo (sem ticket anterior além do atual) → preferir boas-vindas
  const previousTickets = await Ticket.count({
    where: {
      contactId: ticket.contactId,
      companyId: ticket.companyId,
      whatsappId: whatsapp.id,
      id: { [Op.ne]: ticket.id }
    }
  });
  const isNewContactOnConnection = previousTickets === 0;

  const integrationFlowId = parseIntegrationFlowId(queueIntegration);
  const resolvedFlowId = isNewContactOnConnection
    ? whatsapp.flowIdWelcome ||
      whatsapp.flowIdNotPhrase ||
      integrationFlowId
    : whatsapp.flowIdNotPhrase ||
      whatsapp.flowIdWelcome ||
      integrationFlowId;

  if (!resolvedFlowId) {
    logger.warn({
      msg: "FlowBuilder: nenhum flowId na conexão (Welcome/Padrão) nem em jsonContent da integração",
      ticketId: ticket.id,
      whatsappId: whatsapp.id,
      integrationId: queueIntegration.id
    });
    return false;
  }

  const sectorMenuOn = await isSectorMenuEnabled(ticket.companyId);
  if (
    !shouldStartSectorAutomation({
      sectorMenuEnabled: sectorMenuOn,
      requestedMenu: normalizeMessageBodyForComparison(body) === "#",
      alreadyShown: sectorMenuAlreadyShown(ticket)
    })
  ) {
    logger.info({
      msg: "FlowBuilder: menu de setor já exibido ou desligado — fluxo não reiniciado",
      ticketId: ticket.id
    });
    return false;
  }

  return startFlowBuilderForTicket(
    resolvedFlowId,
    whatsapp.id,
    ticket,
    contact,
    msg
  );
};

export const handleMessageIntegration = async (
  msg: proto.IWebMessageInfo,
  wbot: Session,
  queueIntegration: QueueIntegrations,
  ticket: Ticket,
  companyId: number,
  isMenu: boolean = null,
  whatsapp: Whatsapp = null,
  contact: Contact = null,
  isFirstMsg: Ticket | null = null,
): Promise<boolean> => {
  const msgType = getTypeMessage(msg);

  logger.info('🔗 === HANDLE MESSAGE INTEGRATION ===', {
    integrationType: queueIntegration.type,
    integrationId: queueIntegration.id,
    integrationName: queueIntegration.name,
    isMenu,
    ticketId: ticket.id,
    msgType
  });

  if (queueIntegration.type === "n8n" || queueIntegration.type === "webhook") {
    logger.info('📡 Processando integração N8N/Webhook');
    if (queueIntegration?.urlN8N) {
      const options = {
        method: "POST",
        url: queueIntegration?.urlN8N,
        headers: {
          "Content-Type": "application/json"
        },
        json: msg
      };
      try {
        request(options, function (error, response) {
          if (error) {
            throw new Error(error);
          } else {
            console.log(response.body);
          }
        });
      } catch (error) {
        throw new Error(error);
      }
    }
    return true;
  } else if (queueIntegration.type === "typebot") {
    logger.info('🤖 Processando integração Typebot');
    // await typebots(ticket, msg, wbot, queueIntegration);
    await typebotListener({ ticket, msg, wbot, typebot: queueIntegration });
    return true;
  } else if (queueIntegration.type === "flowbuilder") {
    logger.info('🌊 Processando integração FlowBuilder', {
      isMenu,
      ticketLastMessage: ticket.lastMessage,
      ticketStatus: ticket.status
    });

    if (!isMenu) {
      logger.info('✅ FlowBuilder: Modo DIRETO (não é menu)');
      return flowbuilderIntegration(
        msg,
        wbot,
        companyId,
        queueIntegration,
        ticket,
        contact,
        isFirstMsg
      );
    }

    logger.info('📋 FlowBuilder: Modo MENU', {
      lastMessageIsNumber: !isNaN(parseInt(ticket.lastMessage)),
      ticketStatus: ticket.status,
      flowWebhook: ticket.flowWebhook
    });

    if (
      ticket.flowWebhook &&
      ticket.lastFlowId &&
      ticket.status !== "open" &&
      ticket.status !== "closed"
    ) {
      logger.info('✅ Chamando flowBuilderQueue');
      await flowBuilderQueue(
        ticket,
        msg,
        wbot,
        whatsapp,
        companyId,
        contact,
        isFirstMsg
      );
      return true;
    }

    logger.info('FlowBuilder: menu sem fluxo em andamento — inicia boas-vindas');
    return flowbuilderIntegration(
      msg,
      wbot,
      companyId,
      queueIntegration,
      ticket,
      contact,
      isFirstMsg
    );
  } else {
    logger.warn('⚠️ Tipo de integração desconhecido:', queueIntegration.type);
    return false;
  }
};

const flowBuilderQueue = async (
  ticket: Ticket,
  msg: proto.IWebMessageInfo,
  wbot: Session,
  whatsapp: Whatsapp,
  companyId: number,
  contact: Contact,
  isFirstMsg: Ticket
) => {
  const body = getBodyMessage(msg);

  const flow = await FlowBuilderModel.findOne({
    where: {
      id: ticket.flowStopped
    }
  });

  const mountDataContact = {
    number: contact.number,
    name: contact.name,
    email: contact.email
  };

  const nodes: INodes[] = flow.flow["nodes"];
  const connections: IConnections[] = flow.flow["connections"];

  if (!ticket.lastFlowId) {
    return;
  }

  if (
    ticket.status === "closed" ||
    ticket.status === "rating" ||
    ticket.status === "interrupted" ||
    ticket.status === "open"
  ) {
    return;
  }

  await ActionsWebhookService(
    whatsapp.id,
    parseInt(ticket.flowStopped),
    ticket.companyId,
    nodes,
    connections,
    ticket.lastFlowId,
    null,
    "",
    "",
    body,
    ticket.id,
    mountDataContact,
    msg
  );

  //const integrations = await ShowQueueIntegrationService(whatsapp.integrationId, companyId);
  //await handleMessageIntegration(msg, wbot, integrations, ticket, companyId, true, whatsapp);
};


const handleMessage = async (
  msg: proto.IWebMessageInfo,
  wbot: Session,
  companyId: number
): Promise<void> => {
  let mediaSent: Message | undefined;

  if (!isValidMsg(msg)) {
    logger.debug(`Mensagem rejeitada por isValidMsg: ${msg.key.id} (remoteJid: ${msg.key.remoteJid}, empresa: ${companyId})`);
    return;
  }

  try {
    // ========================================================================
    // EXTRAÇÃO PADRONIZADA DE IDENTIFICADORES
    // ========================================================================
    // chatId: ONDE a conversa está (grupo, privado, broadcast)
    // senderId: QUEM enviou a mensagem (participant em grupos, remoteJid em privado)
    // ========================================================================
    const {
      chatId,      // Onde responder (remoteJid)
      senderId,    // Quem enviou (participant ?? remoteJid)
      isGroup,     // É grupo?
      isBroadcast, // É broadcast/status?
      isFromMe     // Foi enviada por mim?
    } = extractMessageContext(msg);

    // Log de debug com identificadores claros
    logger.debug(`📨 Processando mensagem: chatId=${chatId}, senderId=${senderId}, isGroup=${isGroup}, fromMe=${isFromMe}, empresa=${companyId}`);

    let msgContact: IMe;
    let groupContact: Contact | undefined;

    const msgIsGroupBlock = await Setting.findOne({
      where: {
        companyId,
        key: "CheckMsgIsGroup"
      }
    });

    const bodyMessage = getBodyMessage(msg);
    const msgType = getTypeMessage(msg);

    const hasMedia =
      msg.message?.audioMessage ||
      msg.message?.imageMessage ||
      msg.message?.videoMessage ||
      msg.message?.documentMessage ||
      msg.message?.documentWithCaptionMessage ||
      msg.message.stickerMessage;

    // Obter dados do contato (REMETENTE em grupos, CONTATO em privado)
    msgContact = await getContactMessage(msg, wbot);

    // VALIDAÇÃO DE NÚMEROS BRASILEIROS DESABILITADA - Estava bloqueando mensagens legítimas
    // Se necessário reativar, verificar a lógica de validação para não bloquear números válidos
    // if (!msg.key.fromMe && !isGroup) {
    //   const contactNumber = msgContact.id.replace(/\D/g, "");
    //   
    //   if (!isBrazilianNumber(contactNumber)) {
    //     const countryCode = getCountryCode(contactNumber);
    //     
    //     // Log detalhado do bloqueio
    //     logger.warn(formatBlockedNumberLog(contactNumber, countryCode));
    //     logger.info(`Mensagem bloqueada: número inválido ou não-brasileiro (+${countryCode || "sem código"}) - ${contactNumber} (empresa: ${companyId})`);
    //     
    //     // Log adicional para números muito longos (possíveis números estranhos)
    //     if (contactNumber.length > 13) {
    //       logger.warn(`Número bloqueado por ser muito longo (${contactNumber.length} dígitos): ${contactNumber} - Possível número estranho sem código de país`);
    //     }
    //     
    //     return; // Bloqueia o processamento da mensagem
    //   }
    // }

    // Segurança: se a configuração estiver ausente/inválida, manter bloqueio de grupos por padrão.
    const shouldIgnoreGroupMessages =
      isGroup && msgIsGroupBlock?.value !== "disabled";

    if (isGroup && !isBroadcast && chatId) {
      const me = getMeSocket(wbot);
      const sessionUser = (wbot as WASocket).user as { id?: string; lid?: string } | undefined;
      try {
        const quoted = await quotedContextOfMessage(msg);
        await observeLinkedGroupMessage({
          wbot,
          companyId,
          chatId,
          fromMe: !!isFromMe || !!msg.key.fromMe,
          senderName: msg.pushName || "Participante",
          body: bodyMessage || "",
          mentionedJids: mentionedJidsOf(msg),
          profileName: me.name || "",
          phoneJids: [me.id, sessionUser?.lid, sessionUser?.id].filter((item): item is string => !!item),
          messageId: msg.key.id || "",
          isReaction: !!msg.message?.reactionMessage,
          quotedBody: quoted?.body,
          quotedParticipant: quoted?.participant
        });
      } catch (err: any) {
        logger.warn(`Menção no grupo vinculado: ${err?.message || err}`);
      }
    }

    if (shouldIgnoreGroupMessages) return;

    // Em grupos, criar contato separado para o GRUPO (usado para vincular ticket)
    if (isGroup) {
      // Usar chatId (remoteJid) para obter metadados do grupo (com timeout para não travar fila)
      let groupMetaTimer: NodeJS.Timeout | null = null;
      const grupoMeta = await Promise.race([
        wbot.groupMetadata(chatId),
        new Promise<never>((_, reject) => {
          groupMetaTimer = setTimeout(
            () => reject(new Error("groupMetadata timeout (15000ms)")),
            15000
          );
        })
      ]).finally(() => {
        if (groupMetaTimer) clearTimeout(groupMetaTimer);
      });
      const msgGroupContact = {
        id: grupoMeta.id,
        name: grupoMeta.subject,
        // Em Baileys 7.x, owner pode ser LID, ownerPn é o número de telefone
        owner: grupoMeta.ownerPn || grupoMeta.owner,
        descOwner: grupoMeta.descOwnerPn || grupoMeta.descOwner
      };
      groupContact = await verifyContact(msgGroupContact, wbot, companyId);
    }

    const whatsapp = await ShowWhatsAppService(wbot.id!, companyId);

    // contact = contato do REMETENTE (quem enviou a mensagem)
    // Em grupos: é o membro que enviou
    // Em privado: é o contato da conversa
    const contact = await verifyContact(msgContact, wbot, companyId);

    let unreadMessages = 0;

    if (isFromMe) {
      await cacheLayer.set(`contacts:${contact.id}:unreads`, "0");
    } else {
      const unreads = await cacheLayer.get(`contacts:${contact.id}:unreads`);
      unreadMessages = +unreads + 1;
      await cacheLayer.set(
        `contacts:${contact.id}:unreads`,
        `${unreadMessages}`
      );
    }

    const lastMessage = await Message.findOne({
      where: {
        contactId: contact.id,
        companyId
      },
      order: [["createdAt", "DESC"]]
    });

    const isAutomatedInbound =
      !isFromMe && isAutomatedInboundMessage(bodyMessage);

    // Eco de mensagens automáticas (conclusão, saudação, avaliação) — evita reprocessamento
    const hasPromptInWhatsapp = !isNil(whatsapp.promptId);
    if (
      !hasPromptInWhatsapp &&
      unreadMessages === 0 &&
      lastMessage &&
      isDuplicateAutomatedEcho(bodyMessage, [
        whatsapp.complationMessage,
        whatsapp.greetingMessage,
        whatsapp.ratingMessage
      ], contact)
    ) {
      logger.info(
        `Eco de mensagem automática ignorado para contato ${contact.id} (empresa: ${companyId})`
      );
      return;
    }

    const ticket = await FindOrCreateTicketService(
      contact,
      wbot.id!,
      unreadMessages,
      companyId,
      groupContact,
      isFromMe,
      isAutomatedInbound
    );

    // Contato de suporte: grava na conversa direta e não abre fila, bot, menu ou avaliação.
    if (isSupportTicket(ticket)) {
      if (hasMedia) {
        await verifyMediaMessage(msg, ticket, contact);
      } else {
        await verifyMessage(msg, ticket, contact);
      }
      return;
    }

    // Ecos de mensagens automáticas enviadas pelo sistema (fromMe=true) não devem
    // acionar fluxos de atendimento em tickets fechados ou em avaliação.
    if (isFromMe && (ticket.status === "closed" || ticket.status === "rating")) {
      logger.debug(`handleMessage: eco fromMe ignorado — ticket ${ticket.id} em status "${ticket.status}"`);
      return;
    }

    if (!isAutomatedInbound) {
      await provider(ticket, msg, companyId, contact, wbot as WASocket);
    }

    const currentSchedule = await VerifyCurrentSchedule(companyId);
    const scheduleType = await Setting.findOne({
      where: {
        companyId,
        key: "scheduleType"
      }
    });
    const companyClosed =
      !isFromMe &&
      scheduleType?.value === "company" &&
      !isNil(currentSchedule) &&
      currentSchedule.inActivity === false;

    // voltar para o menu inicial

    if (bodyMessage == "#") {
      if (!companyClosed && (await isSectorMenuEnabled(companyId))) {
        await ticket.update({
          queueOptionId: null,
          chatbot: false,
          queueId: null,
          flowWebhook: false,
          lastFlowId: null,
          flowStopped: null,
          lastGreetingSentAt: null
        });
        if (hasWelcomeFlow(whatsapp)) {
          await startFlowBuilderForTicket(
            Number(whatsapp.flowIdWelcome),
            whatsapp.id,
            ticket,
            contact,
            msg
          );
        } else {
          await verifyQueue(wbot, msg, ticket, ticket.contact);
        }
        return;
      }
    }

    const ticketTraking = await FindOrCreateATicketTrakingService({
      ticketId: ticket.id,
      companyId,
      whatsappId: whatsapp?.id
    });

    // Avaliação (rating): não duplicar lógica aqui — verifyMessage / verifyMediaMessage
    // gravam a mensagem primeiro e depois tratam nota 1–3 ou reabertura (texto livre/mídia).

    if (hasMedia) {
      mediaSent = await verifyMediaMessage(msg, ticket, contact);
    } else {
      await verifyMessage(msg, ticket, contact);
    }

    if (isAutomatedInbound) {
      logger.warn({
        msg: "handleMessage: mensagem automática inbound — bots e integrações ignorados",
        companyId,
        contactId: contact.id,
        ticketId: ticket.id,
        bodyPreview: String(bodyMessage || "").slice(0, 80)
      });
      return;
    }

    // Atualiza o ticket se a ultima mensagem foi enviada por mim, para que possa ser finalizado.
    try {
      await ticket.update({
        fromMe: isFromMe
      });
    } catch (e) {
      Sentry.captureException(e);
      console.log(e);
    }

    try {
      if (!isFromMe && scheduleType) {
        /**
         * Tratamento para envio de mensagem quando a empresa está fora do expediente
         * IMPORTANTE: Não bloquear se houver prompt configurado (bot de IA pode precisar responder)
         */
        const hasPrompt = !isNil(whatsapp.promptId) || !isNil(ticket?.promptId);
        if (
          !hasPrompt && // Só bloquear se NÃO houver prompt configurado
          scheduleType.value === "company" &&
          !isNil(currentSchedule) &&
          (!currentSchedule || currentSchedule.inActivity === false)
        ) {
          const oohSettings = await Setting.findAll({
            where: {
              companyId,
              key: { [Op.in]: ["outOfHoursMessage", "companyOutOfHoursMessage"] }
            }
          });
          const settingByKey = new Map(
            oohSettings.map(s => [s.key, String(s.value || "").trim()])
          );
          const outOfHoursText =
            settingByKey.get("outOfHoursMessage") ||
            settingByKey.get("companyOutOfHoursMessage") ||
            String(whatsapp.outOfHoursMessage || "").trim();
          const body = `\u200e ${outOfHoursText}`;

          if (
            outOfHoursText.length > 0 &&
            (await shouldSendOutOfHoursMessage(ticket))
          ) {
            const debouncedSentMessage = debounce(
              async () => {
                const chatJid = getChatJid(ticket);
                const sentMsg = await wbot.sendMessage(
                  chatJid,
                  {
                    text: body
                  }
                );
                if (sentMsg) await verifyMessage(sentMsg, ticket, contact);
              },
              3000,
              ticket.id
            );
            debouncedSentMessage();
          }
          return;
        }

        if (scheduleType.value === "queue" && ticket.queueId !== null) {
          /**
           * Tratamento para envio de mensagem quando a fila está fora do expediente
           */
          const queue = await Queue.findByPk(ticket.queueId);

          const { schedules }: any = queue;
          const now = moment();
          const weekday = now.format("dddd").toLowerCase();
          let schedule = null;

          if (Array.isArray(schedules) && schedules.length > 0) {
            schedule = schedules.find(
              s =>
                s.weekdayEn === weekday &&
                s.startTime !== "" &&
                s.startTime !== null &&
                s.endTime !== "" &&
                s.endTime !== null
            );
          }

          // IMPORTANTE: Não bloquear se houver prompt configurado (bot de IA pode precisar responder)
          const hasPrompt = !isNil(whatsapp.promptId) || !isNil(ticket?.promptId) || !isNil(queue?.promptId);
          if (
            !hasPrompt && // Só bloquear se NÃO houver prompt configurado
            scheduleType.value === "queue" &&
            queue.outOfHoursMessage !== null &&
            queue.outOfHoursMessage !== "" &&
            !isNil(schedule)
          ) {
            const startTime = moment(schedule.startTime, "HH:mm");
            const endTime = moment(schedule.endTime, "HH:mm");

            if (now.isBefore(startTime) || now.isAfter(endTime)) {
              const body = `${queue.outOfHoursMessage}`;
              if (
                queue.outOfHoursMessage &&
                queue.outOfHoursMessage.trim().length > 0 &&
                (await shouldSendOutOfHoursMessage(ticket))
              ) {
                const debouncedSentMessage = debounce(
                  async () => {
                    // Usar getChatJid para obter destino correto
                    const chatJid = getChatJid(ticket);
                    const sentMsg = await wbot.sendMessage(
                      chatJid,
                      {
                        text: body
                      }
                    );
                    if (sentMsg) await verifyMessage(sentMsg, ticket, contact);
                  },
                  3000,
                  ticket.id
                );
                debouncedSentMessage();
              }
              return;
            }
          }
        }
      }
    } catch (e) {
      Sentry.captureException(e);
      console.log(e);
    }

    const flow = await FlowBuilderModel.findOne({
      where: {
        id: ticket.flowStopped
      }
    });

    let isMenu = false;
    let isOpenai = false;
    let isQuestion = false;
    let isIdentify = false;

    if (flow) {
      isMenu =
        flow.flow["nodes"].find((node: any) => node.id === ticket.lastFlowId)
          ?.type === "menu";
      isOpenai =
        flow.flow["nodes"].find((node: any) => node.id === ticket.lastFlowId)
          ?.type === "openai";
      isQuestion =
        flow.flow["nodes"].find((node: any) => node.id === ticket.lastFlowId)
          ?.type === "question";
      isIdentify =
        flow.flow["nodes"].find((node: any) => node.id === ticket.lastFlowId)
          ?.type === "identify";
    }

    if (!isNil(flow) && isMenu && !isFromMe) {
      const body = getBodyMessage(msg);
      if (body) {
        const nodes: INodes[] = flow.flow["nodes"];
        const connections: IConnections[] = flow.flow["connections"];
        const mountDataContact = {
          number: contact.number,
          name: contact.name,
          email: contact.email
        };
        await ActionsWebhookService(
          whatsapp.id,
          parseInt(ticket.flowStopped),
          ticket.companyId,
          nodes,
          connections,
          ticket.lastFlowId,
          null,
          "",
          "",
          body,
          ticket.id,
          mountDataContact,
          msg
        );
      }
      return;
    }

    if (!isNil(flow) && isIdentify && !isFromMe) {
      const body = getBodyMessage(msg);
      if (body) {
        const nodes: INodes[] = flow.flow["nodes"];
        const nodeSelected = flow.flow["nodes"].find(
          (node: any) => node.id === ticket.lastFlowId
        );
        if (!nodeSelected) {
          return;
        }

        const nodeData: any = nodeSelected.data || {};
        const connections: IConnections[] = flow.flow["connections"];
        const digits = String(body).replace(/\D/g, "");
        const failMessage =
          nodeData.failMessage ||
          "Não encontrei esse CNPJ no cadastro. Confira e envie novamente.";

        const sendIdentifyFail = async (text: string) => {
          try {
            await SendWhatsAppMessage({ body: text, ticket });
          } catch (err) {
            logger.warn({
              msg: "identify: falha ao reenviar pergunta de CNPJ",
              ticketId: ticket.id,
              error: (err as Error)?.message || err
            });
          }
        };

        if (digits.length < 11) {
          await sendIdentifyFail(failMessage);
          return;
        }

        const identified = await identifyComputicketClientFromFlow({
          engine_contact_id: ticket.contactId || contact.id,
          contact_number: contact.number,
          cnpj: digits
        });

        if (!identified.linked) {
          await sendIdentifyFail(identified.error || failMessage);
          return;
        }

        const { answerKey } = nodeData.typebotIntegration || {};
        const oldDataWebhook: any = ticket.dataWebhook || {};
        const key = String(answerKey || "cnpj").trim() || "cnpj";
        const companyName = identified.external_client_name || "";
        const nextConn = connections.find(
          (c: any) => c.source === nodeSelected.id
        );
        const nodeIndex = nodes.findIndex(node => node.id === nodeSelected.id);
        const lastFlowId =
          nextConn?.target || nodes[nodeIndex + 1]?.id || nodeSelected.id;

        await ticket.update({
          lastFlowId: lastFlowId,
          dataWebhook: {
            ...oldDataWebhook,
            variables: {
              ...(oldDataWebhook.variables || {}),
              [key]: identified.cnpj || digits,
              cnpj: identified.cnpj || digits,
              empresa: companyName,
              cliente: companyName,
              ...(identified.external_client_id
                ? { external_client_id: String(identified.external_client_id) }
                : {})
            }
          }
        });
        await ticket.save();

        const confirm = String(nodeData.confirmationMessage || "").trim();
        if (confirm) {
          const confirmBody = confirm
            .replace(/{{\s*empresa\s*}}/gi, companyName)
            .replace(/{{\s*cliente\s*}}/gi, companyName)
            .replace(/{{\s*cnpj\s*}}/gi, identified.cnpj || digits);
          try {
            await SendWhatsAppMessage({ body: confirmBody, ticket });
          } catch (err) {
            logger.warn({
              msg: "identify: falha ao enviar confirmação",
              ticketId: ticket.id,
              error: (err as Error)?.message || err
            });
          }
        }

        const mountDataContact = {
          number: contact.number,
          name: contact.name,
          email: contact.email
        };

        await ActionsWebhookService(
          whatsapp.id,
          parseInt(ticket.flowStopped),
          ticket.companyId,
          nodes,
          connections,
          lastFlowId,
          null,
          "",
          "",
          "",
          ticket.id,
          mountDataContact,
          msg
        );
      }

      return;
    }

    if (!isNil(flow) && isQuestion && !isFromMe) {
      console.log(
        "|============= QUESTION =============|",
        JSON.stringify(flow, null, 4)
      );
      const body = getBodyMessage(msg);
      if (body) {
        const nodes: INodes[] = flow.flow["nodes"];
        const nodeSelected = flow.flow["nodes"].find(
          (node: any) => node.id === ticket.lastFlowId
        );
        if (!nodeSelected) {
          return;
        }

        const connections: IConnections[] = flow.flow["connections"];

        const { answerKey } = nodeSelected.data.typebotIntegration || {};
        const oldDataWebhook: any = ticket.dataWebhook || {};
        const key = String(answerKey || "resposta").trim() || "resposta";
        const nextConn = connections.find(
          (c: any) => c.source === nodeSelected.id
        );
        const nodeIndex = nodes.findIndex(node => node.id === nodeSelected.id);
        const lastFlowId =
          nextConn?.target || nodes[nodeIndex + 1]?.id || nodeSelected.id;
        await ticket.update({
          lastFlowId: lastFlowId,
          dataWebhook: {
            ...oldDataWebhook,
            variables: {
              ...(oldDataWebhook.variables || {}),
              [key]: body
            }
          }
        });

        await ticket.save();

        const mountDataContact = {
          number: contact.number,
          name: contact.name,
          email: contact.email
        };

        await ActionsWebhookService(
          whatsapp.id,
          parseInt(ticket.flowStopped),
          ticket.companyId,
          nodes,
          connections,
          lastFlowId,
          null,
          "",
          "",
          "",
          ticket.id,
          mountDataContact,
          msg
        );
      }

      return;
    }

    if (isOpenai && !isNil(flow) && !ticket.queue) {
      const nodeSelected = flow.flow["nodes"].find(
        (node: any) => node.id === ticket.lastFlowId
      );
      const {
        name,
        prompt,
        voice,
        voiceKey,
        voiceRegion,
        maxTokens,
        temperature,
        apiKey,
        queueId,
        maxMessages,
        provider,
        model
      } = nodeSelected.data.typebotIntegration as IOpenAi;

      const openAiSettings = {
        name,
        prompt,
        voice,
        voiceKey,
        voiceRegion,
        maxTokens: parseInt(maxTokens, 10),
        temperature: parseInt(temperature, 10),
        apiKey,
        queueId: parseInt(queueId, 10),
        maxMessages: parseInt(maxMessages, 10),
        provider: provider || "openai",
        model
      };

      await handleOpenAi(
        msg,
        wbot,
        ticket,
        contact,
        mediaSent,
        ticketTraking,
        openAiSettings
      );

      return;
    }

    //openai/gemini na conexao
    if (
      !ticket.queue &&
      !isGroup &&
      !isFromMe &&
      !ticket.userId &&
      !isNil(whatsapp.promptId)
    ) {
      // Buscar prompt para verificar provider
      try {
        const prompt = await ShowPromptService({
          promptId: whatsapp.promptId,
          companyId: ticket.companyId
        });

        logger.info(`🤖 Bot de IA detectado - Ticket: ${ticket.id}, Prompt: ${prompt.name}, Provider: ${prompt.provider}`);

        // Debounce: cancelar processamento anterior se nova mensagem chegar muito rapidamente
        const debounceKey = ticket.id;
        if (aiProcessingDebounces.has(debounceKey)) {
          clearTimeout(aiProcessingDebounces.get(debounceKey)!);
          aiProcessingDebounces.delete(debounceKey);
          logger.debug(`Debounce: cancelando processamento anterior para ticket ${ticket.id}`);
        }

        // Agendar processamento com debounce configurável por agente (padrão 4s)
        const debounceMs = Math.max(0, Number(prompt.messageDebounceSeconds ?? 4)) * 1000;
        const processAI = async () => {
          try {
            await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
          } finally {
            aiProcessingDebounces.delete(debounceKey);
          }
        };

        const debounceTimeout = setTimeout(processAI, debounceMs);
        aiProcessingDebounces.set(debounceKey, debounceTimeout);
      } catch (err: any) {
        logger.error(`Erro ao buscar/iniciar prompt: ${err.message}`, {
          promptId: whatsapp.promptId,
          ticketId: ticket.id,
          companyId: ticket.companyId,
          error: err
        });
        // Se não encontrar prompt, tentar OpenAI por compatibilidade
        try {
          await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
        } catch (openAiErr: any) {
          logger.error(`Erro ao iniciar OpenAI como fallback: ${openAiErr.message}`);
        }
      }
    }

    //integraçao na conexao
    if (
      !isFromMe &&
      !ticket.isGroup &&
      !ticket.queue &&
      !ticket.user &&
      ticket.chatbot &&
      !isNil(whatsapp.integrationId) &&
      !ticket.useIntegration
    ) {

      const integrations = await ShowQueueIntegrationService(
        whatsapp.integrationId,
        companyId
      );

      const flowStarted = await handleMessageIntegration(
        msg,
        wbot,
        integrations,
        ticket,
        companyId,
        isMenu && !!ticket.flowWebhook
      );

      if (flowStarted) {
        await ticket.update({
          useIntegration: true,
          integrationId: integrations.id
        });
        return;
      }
    }

    //openai/gemini na fila ou conexão
    // HIERARQUIA: 1. Fila, 2. Conexão/WhatsApp
    // Garantir que a fila está carregada
    let queueWithPrompt = ticket.queue;
    if (!queueWithPrompt && ticket.queueId) {
      const queue = await Queue.findByPk(ticket.queueId, {
        include: [{ model: Prompt, as: "prompt" }]
      });
      queueWithPrompt = queue;
    }
    
    // Buscar prompt da conexão/WhatsApp
    let whatsappPromptId = null;
    try {
      const whatsappData = await ShowWhatsAppService(wbot.id, ticket.companyId);
      whatsappPromptId = whatsappData.promptId;
    } catch (err) {
      // Ignorar erro
    }
    
    // Sem fila: o agente da conexão fica na frente e escolhe o setor.
    // Com fila: só continua o agente se a própria fila tiver um prompt.
    const promptIdToUse = ticket.queueId
      ? queueWithPrompt?.promptId || null
      : whatsappPromptId || ticket.promptId;
    
    if (
      !isGroup &&
      !isFromMe &&
      !ticket.userId &&
      !isNil(promptIdToUse)
    ) {
      // Se o ticket não tem promptId mas a fila ou conexão tem, atualizar o ticket
      // OU se a fila tem um prompt diferente do ticket, atualizar o ticket
      if (
        (!ticket.promptId && (queueWithPrompt?.promptId || whatsappPromptId)) ||
        (ticket.queueId && queueWithPrompt?.promptId && ticket.promptId !== queueWithPrompt.promptId)
      ) {
        const promptIdToAssign = queueWithPrompt?.promptId || whatsappPromptId;
        await ticket.update({
          promptId: promptIdToAssign,
          useIntegration: true
        });
        const source = queueWithPrompt?.promptId ? `fila ${ticket.queueId}` : "conexão WhatsApp";
        logger.info(`Prompt da ${source} aplicado ao ticket ${ticket.id}`);
      }

      // Buscar prompt para verificar provider
      try {
        const prompt = await ShowPromptService({
          promptId: promptIdToUse,
          companyId: ticket.companyId
        });

        await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
      } catch (err) {
        // Se não encontrar prompt, tentar OpenAI por compatibilidade
        await handleOpenAi(msg, wbot, ticket, contact, mediaSent);
      }
    }

    if (
      !isFromMe &&
      !ticket.isGroup &&
      !ticket.userId &&
      ticket.integrationId &&
      ticket.useIntegration &&
      ticket.queue
    ) {
      console.log("entrou no type 1974");
      const integrations = await ShowQueueIntegrationService(
        ticket.integrationId,
        companyId
      );

      const isFirstMsg = await Ticket.findOne({
        where: {
          contactId: groupContact ? groupContact.id : contact.id,
          companyId,
          whatsappId: whatsapp.id
        },
        order: [["id", "DESC"]]
      });

      const integrationHandled = await handleMessageIntegration(
        msg,
        wbot,
        integrations,
        ticket,
        companyId,
        isMenu,
        whatsapp,
        contact,
        isFirstMsg
      );
      if (integrationHandled || hasOpenedComputicketChamado(ticket)) {
        return;
      }
    }

    await ticket.reload();

    if (hasOpenedComputicketChamado(ticket)) {
      logger.info({
        msg: "handleMessage: chamado já aberto — menu de setor e chatbot não disparados",
        ticketId: ticket.id
      });
      return;
    }

    if (
      !ticket.queueId &&
      !ticket.isGroup &&
      !isFromMe &&
      !ticket.userId &&
      whatsapp.queues.length >= 1 &&
      !ticket.useIntegration &&
      !hasWelcomeFlow(whatsapp) &&
      !ticket.flowWebhook
    ) {
      await verifyQueue(wbot, msg, ticket, contact);

      if (ticketTraking && ticketTraking.chatbotAt === null) {
        await ticketTraking.update({
          chatbotAt: moment().toDate()
        });
      }
    }

    const isFirstMsg = await Ticket.findOne({
      where: {
        contactId: groupContact ? groupContact.id : contact.id,
        companyId,
        whatsappId: whatsapp.id
      },
      order: [["id", "DESC"]]
    });

    // integração flowbuilder
    const checkFlowBuilder = {
      isFromMe: isFromMe,
      isGroup: ticket.isGroup,
      hasQueue: !!ticket.queue,
      hasUser: !!ticket.user,
      hasIntegrationId: !isNil(whatsapp.integrationId),
      integrationId: whatsapp.integrationId,
      useIntegration: ticket.useIntegration
    };

    logger.debug('VERIFICACAO FLOWBUILDER', checkFlowBuilder);

    await ticket.reload();
    const sectorMenuOn = await isSectorMenuEnabled(companyId);
    const restartWelcome = shouldStartSectorAutomation({
      sectorMenuEnabled: sectorMenuOn,
      requestedMenu: false,
      alreadyShown: sectorMenuAlreadyShown(ticket)
    });

    if (
      restartWelcome &&
      !isFromMe &&
      !ticket.isGroup &&
      !ticket.queue &&
      !ticket.user &&
      !ticket.useIntegration &&
      (hasWelcomeFlow(whatsapp) || !isNil(whatsapp.integrationId))
    ) {
      logger.info('✅ Condições atendidas para iniciar fluxo', {
        integrationId: whatsapp.integrationId,
        flowIdWelcome: whatsapp.flowIdWelcome,
        companyId
      });

      let flowStarted = false;
      if (hasWelcomeFlow(whatsapp) && !ticket.flowWebhook) {
        flowStarted = await startFlowBuilderForTicket(
          Number(whatsapp.flowIdWelcome),
          whatsapp.id,
          ticket,
          contact,
          msg
        );
      } else if (!isNil(whatsapp.integrationId)) {
        const integrations = await ShowQueueIntegrationService(
          whatsapp.integrationId,
          companyId
        );
        flowStarted = await handleMessageIntegration(
          msg,
          wbot,
          integrations,
          ticket,
          companyId,
          isMenu && !!ticket.flowWebhook,
          whatsapp,
          contact,
          isFirstMsg
        );
      }

      if (flowStarted) {
        await ticket.update({
          useIntegration: true,
          integrationId: whatsapp.integrationId || ticket.integrationId
        });
        logger.info('✅ FlowBuilder executado', {
          ticketId: ticket.id,
          flowIdWelcome: whatsapp.flowIdWelcome
        });
        return;
      }

      logger.warn('⚠️ FlowBuilder não iniciou', {
        ticketId: ticket.id,
        integrationId: whatsapp.integrationId,
        flowIdWelcome: whatsapp.flowIdWelcome
      });
    } else {
      logger.debug('FlowBuilder NAO foi acionado. Motivos:', {
        bloqueadoPor: {
          isFromMe: isFromMe ? '❌ Mensagem enviada por mim' : '✅',
          isGroup: ticket.isGroup ? '❌ É grupo' : '✅',
          hasQueue: ticket.queue ? '❌ Já tem fila' : '✅',
          hasUser: ticket.user ? '❌ Já tem usuário' : '✅',
          noIntegrationId: isNil(whatsapp.integrationId) ? '❌ WhatsApp sem integrationId' : '✅',
          useIntegration: ticket.useIntegration ? '❌ Ticket já usando integração' : '✅'
        },
        integrationId: whatsapp.integrationId,
        ticketId: ticket.id
      });
    }

    const dontReadTheFirstQuestion = ticket.queue === null;

    await ticket.reload();

    try {
      //Fluxo fora do expediente
      if (!isFromMe && scheduleType && ticket.queueId !== null) {
        /**
         * Tratamento para envio de mensagem quando a fila está fora do expediente
         */
        const queue = await Queue.findByPk(ticket.queueId);

        const { schedules }: any = queue;
        const now = moment();
        const weekday = now.format("dddd").toLowerCase();
        let schedule = null;

        if (Array.isArray(schedules) && schedules.length > 0) {
          schedule = schedules.find(
            s =>
              s.weekdayEn === weekday &&
              s.startTime !== "" &&
              s.startTime !== null &&
              s.endTime !== "" &&
              s.endTime !== null
          );
        }

        if (
          scheduleType.value === "queue" &&
          queue.outOfHoursMessage !== null &&
          queue.outOfHoursMessage !== "" &&
          !isNil(schedule)
        ) {
          const startTime = moment(schedule.startTime, "HH:mm");
          const endTime = moment(schedule.endTime, "HH:mm");

          if (now.isBefore(startTime) || now.isAfter(endTime)) {
            const body = queue.outOfHoursMessage;
            if (await shouldSendOutOfHoursMessage(ticket)) {
              const debouncedSentMessage = debounce(
                async () => {
                  // Usar getChatJid para obter destino correto
                  const chatJid = getChatJid(ticket);
                  const sentMsg = await wbot.sendMessage(
                    chatJid,
                    {
                      text: body
                    }
                  );
                  if (sentMsg) await verifyMessage(sentMsg, ticket, contact);
                },
                3000,
                ticket.id
              );
              debouncedSentMessage();
            }
            return;
          }
        }
      }
    } catch (e) {
      Sentry.captureException(e);
      console.log(e);
    }

    if (
      sectorMenuOn &&
      !hasWelcomeFlow(whatsapp) &&
      !ticket.flowWebhook &&
      !whatsapp?.queues?.length &&
      !ticket.userId &&
      !isGroup &&
      !isFromMe &&
      !sectorMenuAlreadyShown(ticket) &&
      whatsapp.greetingMessage
    ) {
      const canSendGreeting = await shouldSendConnectionGreeting(ticket);

      if (canSendGreeting) {
        const debouncedSentMessage = debounce(
          async () => {
            // Usar getChatJid para obter destino correto
            const chatJid = getChatJid(ticket);
            const greetingBody = formatBody(`${whatsapp.greetingMessage}`, contact);
            if (!greetingBody.trim().replace(/\u200e/g, "").length) {
              return;
            }
            const sentMsg = await wbot.sendMessage(
              chatJid,
              {
                text: greetingBody
              }
            );
            if (sentMsg) await verifyMessage(sentMsg, ticket, contact);
          },
          1000,
          ticket.id
        );
        debouncedSentMessage();
        return;
      }
    }

    if (whatsapp.queues.length == 1 && ticket.queue && !ticket.flowWebhook) {
      if (ticket.chatbot && !isFromMe && msg.key) {
        await handleChartbot(ticket, msg as WAMessage, wbot);
      }
    }

    if (whatsapp.queues.length > 1 && ticket.queue && !ticket.flowWebhook) {
      if (ticket.chatbot && !isFromMe && msg.key) {
        await handleChartbot(ticket, msg as WAMessage, wbot, dontReadTheFirstQuestion);
      }
    }

  } catch (err) {
    console.log(err);
    Sentry.captureException(err);
    logger.error(`Error handling whatsapp message: Err: ${err}`);
  }
};

const handleMsgAck = async (
  msg: WAMessage,
  chat: number | null | undefined
) => {
  const io = getIO();
  const messageId = msg?.key?.id != null ? String(msg.key.id) : "";
  if (!messageId) return;

  try {
    // Busca leve primeiro: só ack para evitar update/emit desnecessários
    const existing = await Message.findByPk(messageId, { attributes: ["id", "ack"] });
    if (existing && existing.ack === chat) {
      return;
    }
    if (!existing) {
      const where: any = { id: messageId };
      if (msg.key.remoteJid) where.remoteJid = msg.key.remoteJid;
      if (msg.key.participant) where.participant = msg.key.participant;
      const alt = await Message.findOne({ where, attributes: ["id", "ack"] });
      if (!alt) {
        logger.debug('Mensagem não encontrada para ACK', { messageId });
        return;
      }
      if (alt.ack === chat) return;
    }

    let messageToUpdate = await Message.findByPk(messageId, {
      include: [
        "contact",
        { model: Message, as: "quotedMsg", include: ["contact"] }
      ]
    });
    if (!messageToUpdate) {
      const where: any = { id: messageId };
      if (msg.key.remoteJid) where.remoteJid = msg.key.remoteJid;
      if (msg.key.participant) where.participant = msg.key.participant;
      messageToUpdate = await Message.findOne({
        where,
        include: [
          "contact",
          { model: Message, as: "quotedMsg", include: ["contact"] }
        ]
      });
    }
    if (!messageToUpdate) return;

    // Para mensagens em grupos, sempre marcar como enviada (ACK = 1)
    // pois o WhatsApp não retorna confirmações de entrega/visualização para grupos
    let ackToSet = chat;
    if (messageToUpdate.fromMe) {
      const ticket = await Ticket.findByPk(messageToUpdate.ticketId, {
        attributes: ["id", "isGroup"]
      });
      if (ticket && ticket.isGroup) {
        // Forçar ACK = 1 (enviada) para grupos
        ackToSet = 1;
        logger.debug('ACK forçado para 1 (enviada) - mensagem em grupo', {
          messageId: messageToUpdate.id,
          ticketId: messageToUpdate.ticketId
        });
      }
    }

    if (messageToUpdate.ack === ackToSet) return;

    await messageToUpdate.update({ ack: ackToSet });
    await messageToUpdate.reload({
      include: [
        "contact",
        { model: Message, as: "quotedMsg", include: ["contact"] }
      ]
    });

    logger.debug('ACK atualizado', { messageId: messageToUpdate.id, ticketId: messageToUpdate.ticketId, ack: chat });

    // Emitir evento para o frontend (reload garante ticketId/companyId/ack corretos)
    io.to(messageToUpdate.ticketId.toString()).emit(
      `company-${messageToUpdate.companyId}-appMessage`,
      {
        action: "update",
        message: messageToUpdate
      }
    );
  } catch (err) {
    Sentry.captureException(err);
    logger.error(`❌ Error handling message ack. Err: ${err}`);
  }
};

const verifyCampaignMessageAndCloseTicket = async (
  message: proto.IWebMessageInfo,
  companyId: number
) => {
  const io = getIO();
  const body = getBodyMessage(message);
  const isCampaign = /\u200c/.test(body);
  if (message.key.fromMe && isCampaign) {
    const messageRecord = await Message.findOne({
      where: { id: message.key.id!, companyId }
    });
    const ticket = await Ticket.findByPk(messageRecord.ticketId);
    await ticket.update({ status: "closed" });

    io.to(`company-${ticket.companyId}-open`)
      .to(`queue-${ticket.queueId}-open`)
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "delete",
        ticket,
        ticketId: ticket.id
      });

    io.to(`company-${ticket.companyId}-${ticket.status}`)
      .to(`queue-${ticket.queueId}-${ticket.status}`)
      .to(ticket.id.toString())
      .emit(`company-${ticket.companyId}-ticket`, {
        action: "update",
        ticket,
        ticketId: ticket.id
      });
  }
};

const filterMessages = (msg: WAMessage): boolean => {
  if (msg.message?.protocolMessage) return false;

  if (
    [
      WAMessageStubType.REVOKE,
      WAMessageStubType.E2E_DEVICE_CHANGED,
      WAMessageStubType.E2E_IDENTITY_CHANGED,
      WAMessageStubType.CIPHERTEXT
    ].includes(msg.messageStubType)
  )
    return false;

  return true;
};

const wbotMessageListener = async (
  wbot: Session,
  companyId: number
): Promise<void> => {
  try {
    wbot.ev.on("messages.upsert", async (messageUpsert: ImessageUpsert) => {
      const messages = messageUpsert.messages
        .filter(filterMessages)
        .map(msg => msg)
        .sort(
          (a, b) => getMessageTimestampSeconds(a) - getMessageTimestampSeconds(b)
        );

      if (!messages || messages.length === 0) {
        logger.debug(`Nenhuma mensagem para processar após filtro (empresa: ${companyId})`);
        return;
      }

      logger.debug(`Processando ${messages.length} mensagem(ns) (empresa: ${companyId})`);

      // Processa chats distintos em paralelo (limitado pelo semáforo global), mantendo
      // ordem estrita por chat via runWithChatMutex no nível externo para evitar que
      // rajadas de um único cliente consumam todos os slots globais (lock inversion).
      await Promise.allSettled(
        messages.map(message => {
          const messageId = message.key.id != null ? String(message.key.id) : "";

          if (!messageId) {
            logger.warn({
              msg: "wbotMessageListener: Mensagem sem ID ignorada",
              remoteJid: message.key.remoteJid,
              fromMe: message.key.fromMe,
              companyId
            });
            return Promise.resolve();
          }

          const chatKey = buildChatMutexKey(
            companyId,
            message.key.remoteJid
          );

          return runWithChatMutex(chatKey, async () => {
            try {
              // Verificação de duplicatas serializada por chat para evitar race conditions
              const existingMessage = await Message.findOne({
                where: { id: messageId, companyId },
                attributes: ["id", "createdAt"]
              });

              if (!existingMessage) {
                logger.debug({
                  msg: "wbotMessageListener: Processando nova mensagem",
                  messageId,
                  companyId,
                  remoteJid: message.key.remoteJid
                });

                await runWithMessageProcessConcurrency(async () => {
                  await handleMessage(message, wbot, companyId);
                  await verifyCampaignMessageAndCloseTicket(message, companyId);
                });
              } else {
                logger.debug({
                  msg: "wbotMessageListener: Mensagem duplicada ignorada",
                  messageId,
                  companyId,
                  existingCreatedAt: existingMessage.createdAt
                });
              }
            } catch (error) {
              logger.error({
                msg: "wbotMessageListener: Erro crítico ao processar mensagem",
                messageId: message.key.id,
                remoteJid: message.key.remoteJid,
                fromMe: message.key.fromMe,
                companyId,
                error: error?.message || error,
                stack: error?.stack
              });
              Sentry.captureException(error, {
                tags: {
                  service: "wbotMessageListener",
                  messageId: message.key.id,
                  companyId
                },
                extra: {
                  remoteJid: message.key.remoteJid,
                  fromMe: message.key.fromMe
                }
              });
              // NÃO re-lançar o erro aqui — continuar processando outras mensagens do batch
            }
          });
        })
      );
    });

    // Debounce ACK updates para evitar centenas de DB/socket por segundo
    const pendingAckByKey = new Map<string, { key: WAMessageUpdate["key"]; status: number }>();
    let ackFlushTimer: NodeJS.Timeout | null = null;
    const flushAckUpdates = () => {
      ackFlushTimer = null;
      if (pendingAckByKey.size === 0) return;
      const entries = Array.from(pendingAckByKey.entries());
      pendingAckByKey.clear();
      const keys = entries.map(([, v]) => v.key);
      try {
        (wbot as WASocket)!.readMessages(keys);
      } catch (_) {}
      entries.forEach(([, v]) => {
        handleMsgAck({ key: v.key } as WAMessage, v.status).catch(() => {});
      });
    };

    wbot.ev.on("messages.update", (messageUpdate: WAMessageUpdate[]) => {
      if (messageUpdate.length === 0) return;

      messageUpdate.forEach((message: WAMessageUpdate) => {
        const id = message.key.id;
        if (!id) return;
        pendingAckByKey.set(id, { key: message.key, status: message.update.status });
      });

      const debounceMs = 800;
      if (ackFlushTimer) clearTimeout(ackFlushTimer);
      ackFlushTimer = setTimeout(flushAckUpdates, debounceMs);
    });

    // Handler para atualizações de mapeamento LID/PN (Baileys 7.x).
    // Decisão atual: o mapeamento NÃO é persistido em banco (sem tabela LidMapping/campo Contact.lid).
    // Apenas logamos e, quando aplicável, contatos existentes são logados; a resolução LID→PN em
    // verifyContact usa getPNForLID do wbot (mapeamento em memória do Baileys). Se no futuro for
    // necessário persistir, adicionar migration + persistência aqui e usar na resolução de contato.
    // O evento pode receber um objeto único { lid, pn } ou um objeto com múltiplos mapeamentos.
    wbot.ev.on("lid-mapping.update", async (mapping: any) => {
      try {
        // O evento pode ter diferentes formatos dependendo da versão do Baileys
        // Tentar tratar ambos os formatos possíveis
        let mappings: Array<{ lid: string; pn: string; jid?: string }> = [];

        if (mapping.lid && mapping.pn) {
          // Formato: { lid: string, pn: string }
          mappings = [{ lid: mapping.lid, pn: mapping.pn }];
        } else if (typeof mapping === 'object' && !mapping.lid) {
          // Formato: { [jid: string]: { lid?: string, phoneNumber?: string } }
          mappings = Object.entries(mapping).map(([jid, value]: [string, any]) => ({
            lid: value.lid || jid,
            pn: value.phoneNumber || value.pn || jid,
            jid
          }));
        } else {
          mappings = [mapping];
        }

        logger.info(`LID mapping atualizado: ${mappings.length} mapeamento(s) (empresa: ${companyId})`);

        // Atualizar contatos existentes com novos mapeamentos LID/PN
        for (const map of mappings) {
          try {
            const phoneNumber = map.pn?.replace(/@.*$/, "").replace(/\D/g, "") || "";

            if (phoneNumber) {
              // Buscar contato pelo número
              const contact = await Contact.findOne({
                where: {
                  number: phoneNumber,
                  companyId
                }
              });

              if (contact) {
                // Atualizar contato com informações de LID se necessário
                // Nota: Pode ser necessário adicionar campo 'lid' ao modelo Contact no futuro
                logger.debug(`Mapeamento LID/PN atualizado para contato ${contact.id}: LID=${map.lid}, PN=${map.pn}`);
              } else {
                logger.debug(`Contato não encontrado para número ${phoneNumber} ao processar LID mapping`);
              }
            }
          } catch (error) {
            logger.error(`Erro ao processar mapeamento LID/PN: ${error}`);
            Sentry.captureException(error);
          }
        }
      } catch (error) {
        logger.error(`Erro ao processar lid-mapping.update: ${error}`);
        Sentry.captureException(error);
      }
    });

    // wbot.ev.on("messages.set", async (messageSet: IMessage) => {
    //   messageSet.messages.filter(filterMessages).map(msg => msg);
    // });
  } catch (error) {
    Sentry.captureException(error);
    logger.error(`Error handling wbot message listener. Err: ${error}`);
  }
};

export { wbotMessageListener, handleMessage };
