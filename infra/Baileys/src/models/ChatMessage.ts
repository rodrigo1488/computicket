import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  PrimaryKey,
  AutoIncrement,
  BelongsTo,
  HasMany,
  ForeignKey
} from "sequelize-typescript";
import User from "./User";
import Chat from "./Chat";
import ChatMessageRead from "./ChatMessageRead";

@Table({ tableName: "ChatMessages" })
class ChatMessage extends Model<ChatMessage> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @ForeignKey(() => Chat)
  @Column
  chatId: number;

  @ForeignKey(() => User)
  @Column
  senderId: number;

  @Column({ defaultValue: "" })
  message: string;

  @Column
  mediaPath: string;

  @Column
  mediaName: string;

  @Column({ defaultValue: false })
  isDeleted: boolean;

  @Column({ defaultValue: false })
  isEdited: boolean;

  @ForeignKey(() => ChatMessage)
  @Column
  quotedMsgId: number;

  @BelongsTo(() => ChatMessage, { foreignKey: "quotedMsgId", as: "quotedMsg" })
  quotedMsg: ChatMessage;

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;

  @BelongsTo(() => Chat)
  chat: Chat;

  @BelongsTo(() => User)
  sender: User;

  @HasMany(() => ChatMessageRead, "messageId")
  reads: ChatMessageRead[];
}

export default ChatMessage;
