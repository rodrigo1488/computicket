import { Op, QueryTypes } from "sequelize";
import sequelize from "../../database";
import ChatMessage from "../../models/ChatMessage";
import ChatMessageRead from "../../models/ChatMessageRead";
import ChatUser from "../../models/ChatUser";
import User from "../../models/User";

export interface MarkChatMessagesReadParams {
  chatId: number;
  userId: number;
}

export interface MarkChatMessagesReadResult {
  messageIds: number[];
  reader: {
    id: number;
    name: string;
    avatar: string | null;
  };
  readAt: string;
  unreadsChanged: boolean;
}

export async function attachReadsToMessages(messages: ChatMessage[]): Promise<void> {
  if (!messages || messages.length === 0) return;
  const ids = messages
    .map(m => Number(m.id))
    .filter(id => Number.isFinite(id) && id > 0);
  if (ids.length === 0) return;

  const rows = await ChatMessageRead.findAll({
    where: { messageId: { [Op.in]: ids } },
    include: [{ model: User, as: "user", attributes: ["id", "name", "avatar"] }],
    order: [
      ["readAt", "DESC"],
      ["id", "DESC"]
    ]
  });

  const byMessageId = new Map<number, ChatMessageRead[]>();
  rows.forEach(row => {
    const mid = Number(row.messageId);
    const bucket = byMessageId.get(mid);
    if (bucket) {
      bucket.push(row);
    } else {
      byMessageId.set(mid, [row]);
    }
  });

  messages.forEach(msg => {
    const list = byMessageId.get(Number(msg.id)) || [];
    msg.setDataValue("reads" as any, list);
  });
}

export default async function MarkChatMessagesReadService({
  chatId,
  userId
}: MarkChatMessagesReadParams): Promise<MarkChatMessagesReadResult> {
  const chatUser = await ChatUser.findOne({ where: { chatId, userId } });
  let unreadsChanged = false;
  if (chatUser && (chatUser.unreads || 0) !== 0) {
    await chatUser.update({ unreads: 0 });
    unreadsChanged = true;
  }

  const now = new Date();
  const readAtIso = now.toISOString();
  let messageIds: number[] = [];

  if (sequelize.getDialect() === "postgres") {
    const inserted = (await sequelize.query(
      `
      INSERT INTO "ChatMessageReads" ("chatId", "messageId", "userId", "readAt", "createdAt", "updatedAt")
      SELECT m."chatId", m."id", :userId, :readAt, :readAt, :readAt
      FROM "ChatMessages" m
      WHERE m."chatId" = :chatId
        AND m."senderId" <> :userId
        AND COALESCE(m."isDeleted", false) = false
        AND NOT EXISTS (
          SELECT 1 FROM "ChatMessageReads" r
          WHERE r."messageId" = m."id" AND r."userId" = :userId
        )
      ON CONFLICT ("messageId", "userId") DO NOTHING
      RETURNING "messageId"
      `,
      {
        replacements: { chatId, userId, readAt: now },
        type: QueryTypes.SELECT
      }
    )) as Array<{ messageId: number }>;

    messageIds = (inserted || [])
      .map(row => Number(row.messageId))
      .filter(id => Number.isFinite(id) && id > 0);
  } else {
    const existing = await ChatMessageRead.findAll({
      where: { chatId, userId },
      attributes: ["messageId"]
    });
    const alreadyRead = new Set(existing.map(r => Number(r.messageId)));
    const unreadMessages = await ChatMessage.findAll({
      where: {
        chatId,
        senderId: { [Op.ne]: userId },
        isDeleted: false
      },
      attributes: ["id"]
    });

    for (const msg of unreadMessages) {
      if (alreadyRead.has(Number(msg.id))) continue;
      try {
        await ChatMessageRead.create({
          chatId,
          messageId: msg.id,
          userId,
          readAt: now
        });
        messageIds.push(Number(msg.id));
      } catch {
        // Ignora corrida em constraint única (messageId, userId)
      }
    }
  }

  const readerUser = await User.findByPk(userId, {
    attributes: ["id", "name", "avatar"]
  });

  return {
    messageIds,
    reader: {
      id: userId,
      name: readerUser?.name || "",
      avatar: (readerUser as any)?.avatar || null
    },
    readAt: readAtIso,
    unreadsChanged
  };
}
