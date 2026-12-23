import { QueryInterface, DataTypes } from "sequelize";

module.exports = {
  up: async (queryInterface: QueryInterface) => {
    await queryInterface.createTable("ChatMessageReads", {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false
      },
      chatId: {
        type: DataTypes.INTEGER,
        references: { model: "Chats", key: "id" },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
        allowNull: false
      },
      messageId: {
        type: DataTypes.INTEGER,
        references: { model: "ChatMessages", key: "id" },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
        allowNull: false
      },
      userId: {
        type: DataTypes.INTEGER,
        references: { model: "Users", key: "id" },
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
        allowNull: false
      },
      readAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW
      },
      createdAt: {
        type: DataTypes.DATE,
        allowNull: false
      },
      updatedAt: {
        type: DataTypes.DATE,
        allowNull: false
      }
    });

    await queryInterface.addIndex("ChatMessageReads", ["messageId", "userId"], {
      unique: true,
      name: "chat_message_reads_message_user_unique"
    });
    await queryInterface.addIndex("ChatMessageReads", ["chatId", "userId"], {
      name: "chat_message_reads_chat_user_idx"
    });
    await queryInterface.addIndex("ChatMessageReads", ["messageId", "readAt"], {
      name: "chat_message_reads_message_read_at_idx"
    });
  },

  down: async (queryInterface: QueryInterface) => {
    await queryInterface.dropTable("ChatMessageReads");
  }
};
