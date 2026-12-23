import sequelize from "./index";
import { logger } from "../utils/logger";

/**
 * Garante no startup que a tabela ChatMessageReads e seus índices existam,
 * mesmo quando o processo sobe via `yarn start:prod` sem rodar `db:migrate`.
 */
export async function ensureChatMessageReadsTable(): Promise<void> {
  const dialect = sequelize.getDialect();
  try {
    if (dialect === "postgres") {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS "ChatMessageReads" (
          "id" SERIAL PRIMARY KEY,
          "chatId" INTEGER NOT NULL REFERENCES "Chats" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "messageId" INTEGER NOT NULL REFERENCES "ChatMessages" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "userId" INTEGER NOT NULL REFERENCES "Users" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
          "readAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
          "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
        )
      `);
      await sequelize.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS "chat_message_reads_message_user_unique"
        ON "ChatMessageReads" ("messageId", "userId")
      `);
      await sequelize.query(`
        CREATE INDEX IF NOT EXISTS "chat_message_reads_chat_user_idx"
        ON "ChatMessageReads" ("chatId", "userId")
      `);
      await sequelize.query(`
        CREATE INDEX IF NOT EXISTS "chat_message_reads_message_read_at_idx"
        ON "ChatMessageReads" ("messageId", "readAt" DESC)
      `);
    }
    logger.info("ChatMessageReads: tabela e índices verificados");
  } catch (err) {
    logger.warn(
      "ensureChatMessageReadsTable: falha não bloqueante",
      (err as Error)?.message || err
    );
  }
}
