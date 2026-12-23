import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  PrimaryKey,
  AutoIncrement,
  BelongsTo,
  ForeignKey,
  DataType
} from "sequelize-typescript";
import User from "./User";
import Chat from "./Chat";
import ChatMessage from "./ChatMessage";

@Table({ tableName: "ChatMessageReads" })
class ChatMessageRead extends Model<ChatMessageRead> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @ForeignKey(() => Chat)
  @Column
  chatId: number;

  @ForeignKey(() => ChatMessage)
  @Column
  messageId: number;

  @ForeignKey(() => User)
  @Column
  userId: number;

  @Column(DataType.DATE)
  readAt: Date;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;

  @BelongsTo(() => Chat)
  chat: Chat;

  @BelongsTo(() => ChatMessage)
  message: ChatMessage;

  @BelongsTo(() => User)
  user: User;
}

export default ChatMessageRead;
