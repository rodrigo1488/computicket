"use client";

import {
  Clock,
  Coffee,
  Hand,
  Heart,
  Laptop,
  PartyPopper,
  Search,
  Smile,
  Sun,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { getEmojiAnimationKind } from "@/lib/emoji";

type EmojiItem = {
  emoji: string;
  keywords: string;
};

type EmojiCategoryKey =
  | "recent"
  | "smileys"
  | "gestures"
  | "hearts"
  | "food"
  | "celebration"
  | "work"
  | "nature";

type EmojiCategory = {
  key: Exclude<EmojiCategoryKey, "recent">;
  label: string;
  items: EmojiItem[];
};

const RECENT_STORAGE_KEY = "computicket.chat.recentEmojis";
const MAX_RECENTS = 24;

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    key: "smileys",
    label: "Rostos e emoções",
    items: [
      { emoji: "😀", keywords: "sorriso feliz alegre smile grin" },
      { emoji: "😃", keywords: "sorriso feliz aberto smile" },
      { emoji: "😄", keywords: "sorriso riso feliz laugh" },
      { emoji: "😁", keywords: "sorriso dentes feliz grin" },
      { emoji: "😆", keywords: "riso gargalhada haha lol" },
      { emoji: "😅", keywords: "suor alivio riso nervoso sweat" },
      { emoji: "🤣", keywords: "gargalhada rolando rir lol rofl" },
      { emoji: "😂", keywords: "chorando de rir lagrimas alegria joy lol" },
      { emoji: "🙂", keywords: "sorriso leve ok slight smile" },
      { emoji: "🙃", keywords: "ponta cabeca ironia upside down" },
      { emoji: "😉", keywords: "piscada piscando wink" },
      { emoji: "😊", keywords: "sorriso timido fofo blush" },
      { emoji: "😇", keywords: "anjo inocente santo angel" },
      { emoji: "🥰", keywords: "apaixonado coracoes amor love" },
      { emoji: "😍", keywords: "olhos coracao apaixonado amor love" },
      { emoji: "🤩", keywords: "estrelas maravilhado incrivel star" },
      { emoji: "😘", keywords: "beijo coracao kiss love" },
      { emoji: "😗", keywords: "beijo kiss" },
      { emoji: "😚", keywords: "beijo timido kiss" },
      { emoji: "😋", keywords: "delicia gostoso lingua yum" },
      { emoji: "😛", keywords: "lingua brincadeira tongue" },
      { emoji: "😜", keywords: "piscada lingua brincadeira wink tongue" },
      { emoji: "🤪", keywords: "louco maluco zany crazy" },
      { emoji: "😝", keywords: "lingua riso brincadeira" },
      { emoji: "🤑", keywords: "dinheiro rico money" },
      { emoji: "🤗", keywords: "abraco carinho hug" },
      { emoji: "🤭", keywords: "ops segredo riso timido" },
      { emoji: "🤫", keywords: "silencio shh segredo quiet" },
      { emoji: "🤔", keywords: "pensando duvida reflexao thinking" },
      { emoji: "🫡", keywords: "continencia sim senhor entendido salute" },
      { emoji: "🤐", keywords: "boca fechada segredo ziper" },
      { emoji: "🤨", keywords: "desconfiado sobrancelha" },
      { emoji: "😐", keywords: "neutro serio neutral" },
      { emoji: "😑", keywords: "sem expressao tedio" },
      { emoji: "😶", keywords: "sem palavras mudo" },
      { emoji: "😏", keywords: "malicia sorriso canto smirk" },
      { emoji: "😒", keywords: "tedio chateado unamused" },
      { emoji: "🙄", keywords: "revirando olhos eyeroll" },
      { emoji: "😬", keywords: "tenso careta nervoso grimace" },
      { emoji: "😌", keywords: "alivio paz tranquilo relieved" },
      { emoji: "😔", keywords: "triste pensativo cabisbaixo sad" },
      { emoji: "😪", keywords: "sono cansado sleepy" },
      { emoji: "😴", keywords: "dormindo sono zzz sleep" },
      { emoji: "😷", keywords: "mascara doente saude mask" },
      { emoji: "🤒", keywords: "febre termometro doente sick" },
      { emoji: "🤕", keywords: "machucado curativo dor" },
      { emoji: "🤢", keywords: "enjoo nojo nauseated" },
      { emoji: "🥵", keywords: "calor quente suando hot" },
      { emoji: "🥶", keywords: "frio congelando gelado cold" },
      { emoji: "🥴", keywords: "tonto confuso woozy" },
      { emoji: "😵", keywords: "tonto chocado dizzy" },
      { emoji: "🤯", keywords: "mente explodindo chocado mind blown" },
      { emoji: "🤠", keywords: "cauboi chapeu cowboy" },
      { emoji: "🥳", keywords: "festa aniversario comemoracao party" },
      { emoji: "😎", keywords: "oculos escuro legal top cool" },
      { emoji: "🤓", keywords: "nerd oculos estudo geek" },
      { emoji: "🧐", keywords: "monoculo investigando analisando" },
      { emoji: "😕", keywords: "confuso duvida confused" },
      { emoji: "😟", keywords: "preocupado worried" },
      { emoji: "🙁", keywords: "triste chateado frown" },
      { emoji: "😮", keywords: "surpreso boca aberta surprised" },
      { emoji: "😯", keywords: "espantado surpreso hushed" },
      { emoji: "😲", keywords: "chocado admirado astonished" },
      { emoji: "😳", keywords: "vergonha corado flushed" },
      { emoji: "🥺", keywords: "por favor olhinhos pidao pleading" },
      { emoji: "😦", keywords: "assustado preocupado" },
      { emoji: "😨", keywords: "medo assustado fear" },
      { emoji: "😰", keywords: "ansioso suor nervoso anxious" },
      { emoji: "😢", keywords: "chorando lagrima triste cry sad" },
      { emoji: "😭", keywords: "chorando muito prantos sob cry" },
      { emoji: "😱", keywords: "grito susto desespero scream" },
      { emoji: "😤", keywords: "bravo bufando determinado triumph" },
      { emoji: "😡", keywords: "raiva bravo furioso angry" },
      { emoji: "🤬", keywords: "xingando furioso raiva cursing" },
      { emoji: "😈", keywords: "diabinho travesso devil" },
      { emoji: "💀", keywords: "caveira morto rir skull" },
      { emoji: "🤡", keywords: "palhaco clown" },
      { emoji: "👻", keywords: "fantasma ghost" },
      { emoji: "🤖", keywords: "robo bot ia ai" },
      { emoji: "💩", keywords: "coco brincadeira poop" },
    ],
  },
  {
    key: "gestures",
    label: "Gestos e pessoas",
    items: [
      { emoji: "👍", keywords: "joinha ok positivo curtir like thumbs up" },
      { emoji: "👎", keywords: "negativo nao curtir dislike thumbs down" },
      { emoji: "👏", keywords: "palmas parabens aplausos clap" },
      { emoji: "🙌", keywords: "comemorar viva maos cima praise" },
      { emoji: "👐", keywords: "maos abertas" },
      { emoji: "🫶", keywords: "coracao maos carinho heart hands" },
      { emoji: "🤝", keywords: "aperto mao acordo fechado parceria handshake" },
      { emoji: "🙏", keywords: "obrigado por favor rezar gratidao pray thanks" },
      { emoji: "✌️", keywords: "paz vitoria dois peace victory" },
      { emoji: "🤞", keywords: "dedos cruzados sorte luck" },
      { emoji: "🤟", keywords: "te amo rock love you" },
      { emoji: "🤘", keywords: "rock metal" },
      { emoji: "🤙", keywords: "liga me chama shaka call" },
      { emoji: "👌", keywords: "ok perfeito certo" },
      { emoji: "🤌", keywords: "perfeito italiano chefe" },
      { emoji: "👋", keywords: "oi tchau aceno ola wave hello bye" },
      { emoji: "🤚", keywords: "pare mao levantada stop" },
      { emoji: "✋", keywords: "pare mao high five" },
      { emoji: "💪", keywords: "forca foco musculo strong" },
      { emoji: "👆", keywords: "cima apontando up" },
      { emoji: "👇", keywords: "baixo apontando down" },
      { emoji: "👈", keywords: "esquerda apontando left" },
      { emoji: "👉", keywords: "direita apontando right" },
      { emoji: "✍️", keywords: "escrevendo anotando write" },
      { emoji: "🤳", keywords: "selfie celular foto" },
      { emoji: "👀", keywords: "olhos olhando vendo eyes" },
      { emoji: "🧠", keywords: "cerebro ideia inteligente brain" },
      { emoji: "🗣️", keywords: "falando voz aviso" },
      { emoji: "👨‍💻", keywords: "programador tecnico computador dev" },
      { emoji: "👩‍💻", keywords: "programadora tecnica computador dev" },
      { emoji: "🙋‍♂️", keywords: "eu pergunta levantando mao" },
      { emoji: "🙋‍♀️", keywords: "eu pergunta levantando mao" },
      { emoji: "🤦‍♂️", keywords: "nao acredito facepalm" },
      { emoji: "🤦‍♀️", keywords: "nao acredito facepalm" },
      { emoji: "🤷‍♂️", keywords: "nao sei tanto faz shrug" },
      { emoji: "🤷‍♀️", keywords: "nao sei tanto faz shrug" },
    ],
  },
  {
    key: "hearts",
    label: "Corações e símbolos",
    items: [
      { emoji: "❤️", keywords: "coracao vermelho amor love heart red" },
      { emoji: "🩷", keywords: "coracao rosa amor heart pink" },
      { emoji: "🧡", keywords: "coracao laranja amor heart orange" },
      { emoji: "💛", keywords: "coracao amarelo amizade heart yellow" },
      { emoji: "💚", keywords: "coracao verde heart green" },
      { emoji: "💙", keywords: "coracao azul heart blue" },
      { emoji: "💜", keywords: "coracao roxo heart purple" },
      { emoji: "🖤", keywords: "coracao preto heart black" },
      { emoji: "🤍", keywords: "coracao branco paz heart white" },
      { emoji: "🤎", keywords: "coracao marrom heart brown" },
      { emoji: "💔", keywords: "coracao partido triste broken heart" },
      { emoji: "❤️‍🔥", keywords: "coracao fogo paixao heart fire" },
      { emoji: "💕", keywords: "dois coracoes amor hearts" },
      { emoji: "💞", keywords: "coracoes girando amor" },
      { emoji: "💓", keywords: "coracao batendo amor heartbeat" },
      { emoji: "💗", keywords: "coracao crescendo amor" },
      { emoji: "💖", keywords: "coracao brilho amor sparkling" },
      { emoji: "💘", keywords: "coracao flecha cupido" },
      { emoji: "💝", keywords: "coracao presente laco" },
      { emoji: "💯", keywords: "cem perfeito nota 100" },
      { emoji: "💢", keywords: "raiva bravo" },
      { emoji: "💥", keywords: "explosao boom impacto" },
      { emoji: "💫", keywords: "estrela tonto brilho" },
      { emoji: "💬", keywords: "balao conversa mensagem chat" },
      { emoji: "✅", keywords: "certo concluido aprovado ok check" },
      { emoji: "❌", keywords: "errado cancelar erro x" },
      { emoji: "⚠️", keywords: "atencao alerta aviso warning" },
      { emoji: "❗", keywords: "exclamacao importante alerta" },
      { emoji: "❓", keywords: "interrogacao duvida pergunta" },
      { emoji: "🔴", keywords: "circulo vermelho status" },
      { emoji: "🟡", keywords: "circulo amarelo status" },
      { emoji: "🟢", keywords: "circulo verde online status" },
      { emoji: "🔵", keywords: "circulo azul status" },
      { emoji: "📌", keywords: "fixar pin alfinete" },
      { emoji: "🚩", keywords: "bandeira alerta flag" },
      { emoji: "🇧🇷", keywords: "brasil bandeira brazil br" },
    ],
  },
  {
    key: "food",
    label: "Comida e bebida",
    items: [
      { emoji: "☕", keywords: "cafe pausa manha coffee" },
      { emoji: "🍵", keywords: "cha tea" },
      { emoji: "🥤", keywords: "refrigerante suco copo drink" },
      { emoji: "🍺", keywords: "cerveja happy hour beer" },
      { emoji: "🍻", keywords: "brinde cerveja cheers" },
      { emoji: "🥂", keywords: "brinde champanhe comemoracao" },
      { emoji: "🍷", keywords: "vinho taca wine" },
      { emoji: "🍕", keywords: "pizza lanche" },
      { emoji: "🍔", keywords: "hamburguer lanche burger" },
      { emoji: "🍟", keywords: "batata frita fries" },
      { emoji: "🌭", keywords: "cachorro quente hotdog" },
      { emoji: "🥪", keywords: "sanduiche lanche" },
      { emoji: "🌮", keywords: "taco comida" },
      { emoji: "🍝", keywords: "macarrao almoco pasta" },
      { emoji: "🍣", keywords: "sushi japones" },
      { emoji: "🥗", keywords: "salada almoco saudavel" },
      { emoji: "🍩", keywords: "rosquinha doce donut" },
      { emoji: "🍪", keywords: "biscoito cookie" },
      { emoji: "🎂", keywords: "bolo aniversario parabens cake" },
      { emoji: "🍰", keywords: "fatia bolo doce cake" },
      { emoji: "🍫", keywords: "chocolate doce" },
      { emoji: "🍦", keywords: "sorvete gelado ice cream" },
      { emoji: "🍎", keywords: "maca fruta apple" },
      { emoji: "🍌", keywords: "banana fruta" },
    ],
  },
  {
    key: "celebration",
    label: "Atividades e celebrações",
    items: [
      { emoji: "🎉", keywords: "festa confete parabens comemoracao party" },
      { emoji: "🎊", keywords: "confete festa comemoracao" },
      { emoji: "🎈", keywords: "balao festa aniversario" },
      { emoji: "🎁", keywords: "presente aniversario gift" },
      { emoji: "🏆", keywords: "trofeu campeao vitoria meta trophy" },
      { emoji: "🥇", keywords: "medalha ouro primeiro lugar" },
      { emoji: "🎯", keywords: "alvo meta objetivo foco target" },
      { emoji: "🚀", keywords: "foguete lancamento rapido sucesso rocket" },
      { emoji: "✨", keywords: "brilho magica destaque sparkles" },
      { emoji: "🔥", keywords: "fogo quente top incrivel fire" },
      { emoji: "⚡", keywords: "raio rapido energia zap lightning" },
      { emoji: "⭐", keywords: "estrela favorito destaque star" },
      { emoji: "🌟", keywords: "estrela brilhante destaque" },
      { emoji: "🎵", keywords: "musica nota" },
      { emoji: "🎶", keywords: "musica notas" },
      { emoji: "⚽", keywords: "futebol bola jogo" },
      { emoji: "🎮", keywords: "videogame jogo game" },
      { emoji: "🎬", keywords: "filme video cinema" },
      { emoji: "📸", keywords: "camera foto flash" },
      { emoji: "📣", keywords: "megafone anuncio aviso" },
    ],
  },
  {
    key: "work",
    label: "Trabalho e objetos",
    items: [
      { emoji: "💻", keywords: "notebook computador trabalho laptop" },
      { emoji: "🖥️", keywords: "desktop monitor computador" },
      { emoji: "🖨️", keywords: "impressora imprimir printer" },
      { emoji: "⌨️", keywords: "teclado keyboard" },
      { emoji: "🖱️", keywords: "mouse computador" },
      { emoji: "📱", keywords: "celular telefone smartphone" },
      { emoji: "📞", keywords: "telefone ligacao chamada phone" },
      { emoji: "📧", keywords: "email correio mensagem" },
      { emoji: "📎", keywords: "clipe anexo arquivo" },
      { emoji: "📁", keywords: "pasta arquivo documento folder" },
      { emoji: "📄", keywords: "documento folha arquivo pdf" },
      { emoji: "📝", keywords: "nota anotacao rascunho memo" },
      { emoji: "📅", keywords: "calendario data agenda calendar" },
      { emoji: "⏰", keywords: "alarme hora prazo relogio clock" },
      { emoji: "⏳", keywords: "ampulheta aguardando tempo" },
      { emoji: "🔒", keywords: "cadeado fechado seguranca senha lock" },
      { emoji: "🔓", keywords: "cadeado aberto desbloqueado" },
      { emoji: "🔑", keywords: "chave acesso senha key" },
      { emoji: "🔧", keywords: "chave ferramenta manutencao suporte wrench" },
      { emoji: "🛠️", keywords: "ferramentas manutencao suporte tools" },
      { emoji: "⚙️", keywords: "engrenagem configuracao settings" },
      { emoji: "💡", keywords: "lampada ideia dica solucao idea" },
      { emoji: "💰", keywords: "dinheiro valor orcamento financeiro money" },
      { emoji: "🧾", keywords: "recibo nota fiscal fatura" },
      { emoji: "📦", keywords: "caixa entrega pacote produto box" },
      { emoji: "🚚", keywords: "caminhao entrega frete" },
      { emoji: "🔍", keywords: "lupa buscar pesquisar search" },
      { emoji: "📊", keywords: "grafico relatorio dados chart" },
    ],
  },
  {
    key: "nature",
    label: "Natureza e clima",
    items: [
      { emoji: "☀️", keywords: "sol dia bom dia quente sun" },
      { emoji: "🌤️", keywords: "sol nuvem tempo" },
      { emoji: "⛅", keywords: "nublado nuvem" },
      { emoji: "🌧️", keywords: "chuva tempo rain" },
      { emoji: "⛈️", keywords: "tempestade raio chuva" },
      { emoji: "🌈", keywords: "arco iris cores rainbow" },
      { emoji: "🌙", keywords: "lua noite boa noite moon" },
      { emoji: "🌍", keywords: "planeta terra mundo" },
      { emoji: "🌸", keywords: "flor primavera" },
      { emoji: "🌹", keywords: "rosa flor" },
      { emoji: "🌻", keywords: "girassol flor" },
      { emoji: "🍀", keywords: "trevo sorte" },
      { emoji: "🐶", keywords: "cachorro cao dog" },
      { emoji: "🐱", keywords: "gato cat" },
      { emoji: "🦁", keywords: "leao forca" },
      { emoji: "🦋", keywords: "borboleta" },
    ],
  },
];

const ALL_EMOJIS = EMOJI_CATEGORIES.flatMap((c) => c.items);

const CATEGORY_TABS: { key: EmojiCategoryKey; label: string; icon: typeof Smile }[] = [
  { key: "recent", label: "Recentes", icon: Clock },
  { key: "smileys", label: "Rostos", icon: Smile },
  { key: "gestures", label: "Gestos", icon: Hand },
  { key: "hearts", label: "Corações", icon: Heart },
  { key: "food", label: "Comidas", icon: Coffee },
  { key: "celebration", label: "Celebrações", icon: PartyPopper },
  { key: "work", label: "Trabalho", icon: Laptop },
  { key: "nature", label: "Natureza", icon: Sun },
];

function readRecents(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function saveRecent(emoji: string): string[] {
  const next = [emoji, ...readRecents().filter((item) => item !== emoji)].slice(0, MAX_RECENTS);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignora erro de quota
    }
  }
  return next;
}

export function EmojiPickerPopover({
  anchor,
  onClose,
  onSelect,
}: {
  anchor: HTMLElement | null;
  onClose: () => void;
  onSelect: (emoji: string) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const [query, setQuery] = useState("");
  const [recents, setRecents] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<EmojiCategoryKey>("smileys");

  useEffect(() => {
    if (!anchor) return;
    const saved = readRecents();
    setRecents(saved);
    setActiveTab(saved.length > 0 ? "recent" : "smileys");
    setQuery("");
  }, [anchor]);

  useLayoutEffect(() => {
    if (!anchor) return;
    const width = Math.min(340, window.innerWidth - 16);
    const place = () => {
      if (!anchor.isConnected) {
        onClose();
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const h = ref.current?.offsetHeight || 360;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      let top = rect.top - h - 8;
      if (top < 8) {
        top = Math.min(window.innerHeight - h - 8, rect.bottom + 8);
      }
      setPos({ top: Math.max(8, top), left });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    if (!anchor) return;
    const onDoc = (e: MouseEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchor.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [anchor, onClose]);

  const filteredItems = useMemo(() => {
    const term = query
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (term) {
      return ALL_EMOJIS.filter(
        (item) => item.emoji.includes(term) || item.keywords.includes(term),
      );
    }
    if (activeTab === "recent") {
      return recents.map((emoji) => ({ emoji, keywords: "" }));
    }
    return EMOJI_CATEGORIES.find((cat) => cat.key === activeTab)?.items || [];
  }, [query, activeTab, recents]);

  if (!anchor || typeof document === "undefined") return null;

  const handlePick = (emoji: string) => {
    setRecents(saveRecent(emoji));
    onSelect(emoji);
  };

  const activeCategoryLabel = query.trim()
    ? `Resultados (${filteredItems.length})`
    : activeTab === "recent"
      ? "Usados recentemente"
      : EMOJI_CATEGORIES.find((c) => c.key === activeTab)?.label || "";

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Selecionar emoji"
      style={{
        position: "fixed",
        top: pos.top,
        left: pos.left,
        width: "min(340px, calc(100vw - 16px))",
        zIndex: 50,
      }}
      className="flex flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-line bg-wash/50 px-1.5 py-1">
        {CATEGORY_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = !query.trim() && activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setQuery("");
                setActiveTab(tab.key);
              }}
              title={tab.label}
              aria-label={tab.label}
              className={cn(
                "relative inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors",
                active ? "bg-surface text-brand shadow-sm" : "text-muted hover:text-ink",
              )}
            >
              <Icon className="h-4 w-4" />
            </button>
          );
        })}
      </div>

      <div className="border-b border-line p-2">
        <div className="flex items-center gap-2 rounded-lg border border-line bg-wash px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-muted" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar emoji…"
            className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none placeholder:text-muted"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="text-muted hover:text-ink"
              aria-label="Limpar busca"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="px-2.5 pt-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
          {activeCategoryLabel}
        </p>
      </div>

      <div className="h-56 overflow-y-auto overscroll-contain p-2">
        {filteredItems.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted">
            {activeTab === "recent" && !query.trim()
              ? "Os emojis usados recentemente aparecerão aqui."
              : "Nenhum emoji encontrado."}
          </p>
        ) : (
          <div className="grid grid-cols-8 gap-0.5">
            {filteredItems.map((item, idx) => (
              <button
                key={`${item.emoji}-${idx}`}
                type="button"
                onClick={() => handlePick(item.emoji)}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-xl leading-none transition hover:scale-110 hover:bg-wash active:scale-90"
                title={item.emoji}
              >
                {item.emoji}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function AnimatedSingleEmoji({ emoji }: { emoji: string }) {
  const [replayCount, setReplayCount] = useState(0);
  const kind = getEmojiAnimationKind(emoji);

  return (
    <div className="flex items-center justify-center py-1">
      <button
        type="button"
        onClick={() => setReplayCount((c) => c + 1)}
        title="Clique para repetir a animação"
        className="cursor-pointer bg-transparent p-0 text-5xl leading-none select-none"
      >
        <span
          key={replayCount}
          className={cn("chat-emoji-single", `chat-emoji-anim-${kind}`)}
        >
          {emoji}
        </span>
      </button>
    </div>
  );
}
