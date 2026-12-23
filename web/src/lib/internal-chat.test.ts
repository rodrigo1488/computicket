import assert from "node:assert/strict";
import { describe, it } from "node:test";

// Testa a lógica de merge/ordenação/enriquecimento de leituras por mensagem
// (3 mais recentes primeiro + exclusão do próprio remetente + deduplicação)
import {
  isPlaceholderName,
  mergeParticipant,
  publicInternalMediaUrl,
  type InternalChatMessageRead,
  type InternalChatParticipant,
} from "./internal-chat.ts";

// Importamos mergeMessageReads diretamente para validar o contrato real usado na UI
import { mergeMessageReads } from "./internal-chat.ts";

describe("mergeMessageReads", () => {
  it("ordena visualizações da mais recente para a mais antiga, exclui o remetente e deduplica", () => {
    const participants: InternalChatParticipant[] = [
      { id: 1, name: "Autor", avatar: "avatars/autor.png" },
      { id: 2, name: "Bruno", avatar: "/flask/internal-chat/api/media/avatars/bruno.png" },
      { id: 3, name: "Carla", avatar: "/flask/internal-chat/api/media/avatars/carla.png" },
      { id: 4, name: "Daniela", avatar: null },
      { id: 5, name: "Eduardo", avatar: null },
    ];

    const existing: InternalChatMessageRead[] = [
      { user: { id: 1, name: "Autor" }, readAt: "2026-12-29T13:20:00.000Z" },
      { user: { id: 2, name: "Colaborador", avatar: null }, readAt: "2026-12-29T13:10:00.000Z" },
      { user: { id: 3, name: "Carla", avatar: null }, readAt: "2026-12-29T13:12:00.000Z" },
    ];

    const incoming: InternalChatMessageRead[] = [
      { user: { id: 4, name: "Daniela" }, readAt: "2026-12-29T13:15:00.000Z" },
      { user: { id: 5, name: "Eduardo" }, readAt: "2026-12-29T13:18:00.000Z" },
      // Duplicata mais antiga de Bruno não deve sobrescrever o horário mais recente
      { user: { id: 2, name: "Bruno" }, readAt: "2026-12-29T13:09:00.000Z" },
    ];

    const merged = mergeMessageReads(existing, incoming, {
      senderId: 1,
      participants,
    });

    assert.deepEqual(
      merged.map((r) => r.user.id),
      [5, 4, 3, 2],
    );
    // Enriquecido com nome e avatar de participants mesmo quando o socket enviou "Colaborador" / null
    const bruno = merged[3];
    assert.equal(bruno.user.name, "Bruno");
    assert.equal(bruno.user.avatar, "/flask/internal-chat/api/media/avatars/bruno.png");
    assert.equal(bruno.readAt, "2026-12-29T13:10:00.000Z");

    // Top 3 mais recentes + +1 excedente
    assert.deepEqual(
      merged.slice(0, 3).map((r) => r.user.name),
      ["Eduardo", "Daniela", "Carla"],
    );
    assert.deepEqual(
      merged.slice(3).map((r) => r.user.name),
      ["Bruno"],
    );

    assert.equal(isPlaceholderName("Colaborador"), true);
    assert.ok(mergeParticipant({ id: 2, name: "Bruno" }, { id: 2, name: "Colaborador" }));
    assert.equal(publicInternalMediaUrl("avatars/x.png"), "/flask/internal-chat/api/media/avatars/x.png");
  });
});
