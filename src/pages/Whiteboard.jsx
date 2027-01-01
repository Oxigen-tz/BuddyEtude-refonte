import React, { useRef, useState, useEffect, useLayoutEffect, useCallback, useMemo } from "react";
import { readGroup, readStroke } from "@/lib/readDoc";
import { isSafeFileUrl } from "@/lib/sessions";
import { createPortal, flushSync } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { db, storage } from "../firebase/config";
import { ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage";
import {
  doc, getDoc, setDoc, onSnapshot, collection, query, orderBy, deleteDoc,
  serverTimestamp, writeBatch, updateDoc, runTransaction,
} from "firebase/firestore";
import { Button } from "@/components/ui/button";
import { HexColorPicker } from "react-colorful";
import { toast } from "sonner";
import {
  X, Eraser, Pen, Trash2, Download, Circle, Palette, Plus, Undo2, Redo2, Type, ChevronLeft, ChevronRight,
  FileUp, FileMinus, Loader2, MousePointer2, PencilLine, Bold, Italic, Underline, AlignLeft, AlignCenter,
  AlignRight, Highlighter, WrapText, Check, ChevronDown, AArrowDown, AArrowUp, Baseline, ZoomIn, ZoomOut,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/AuthContext";
import { pairMembers } from "@/lib/pairs";

// Tableau blanc partagé par un binôme (whiteboards/<paire de uids>) ou par un groupe
// (whiteboards/grp-<id du groupe>). Plusieurs pages (champ "page" des traits, pageCount du
// tableau) ; un PDF ou une photo importés deviennent des pages, en fond (backgrounds).
// Chaque élément (trait ou texte) est un document de la sous-collection "strokes" : pas de limite
// d'1 Mo, pas de conflit quand plusieurs dessinent en même temps.
// Outils : sélection (déplacer, recolorer, redimensionner, supprimer un élément), stylo, texte
// (cliquer sur un texte pour le modifier, le faire glisser pour le déplacer), gomme.
// Défaire / Refaire portent sur MES actions de la séance (ajout, déplacement, modification,
// suppression) ; au-delà, « Défaire » retire mon dernier trait de la page, comme avant.

const CANVAS_WIDTH = 1200;
const CANVAS_HEIGHT = 800;
const BRUSH_SIZES = [2, 6, 12, 24];
const FONT_SIZES = { 2: 16, 6: 24, 12: 36, 24: 64 };   // ≥ 16 px : l'iPhone ne zoome pas sur la saisie
const LINE_HEIGHT = 1.25;
const MAX_TEXT = 500;
const MAX_POINTS = 6000;     // coordonnées par trait (x, y à la suite) : voir firestore.rules
const MIN_DISTANCE = 2;      // en dessous, un point n'apporte rien et alourdit le trait
const ZOOM_MIN = 1, ZOOM_MAX = 4; // zoom du tableau (1 = tableau entier à l'écran)
const DRAG_THRESHOLD = 4;    // en dessous, c'est un clic et non un glisser
const MAX_PAGES = 200;       // voir firestore.rules
const MAX_PDF_PAGES = 20;    // pages importées par PDF
const MAX_PDF_SIZE = 30 * 1024 * 1024;
const MAX_IMAGE_SIZE = 25 * 1024 * 1024; // photo de téléphone en pleine résolution
const PDF_RENDER_SCALE = 1.5; // fonds rendus en 1800 × 1200 pour rester nets
// Valeur d'un champ absent (anciens éléments), pour pouvoir le « défaire »
const FIELD_DEFAULTS = {
  fontSize: 24, color: "ink", width: 6, fontFamily: "sans", bold: null, italic: false, underline: false,
  align: "left", w: null, h: null, highlight: null,
};
// Mise en forme d'une zone de texte (comme dans un traitement de texte) : police, taille, gras,
// italique, souligné, alignement, couleur, surlignage, largeur du cadre (retour à la ligne auto).
const FONT_FAMILIES = {
  sans: "Inter, ui-sans-serif, system-ui, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "'Courier New', ui-monospace, monospace",
  hand: "'Comic Sans MS', 'Segoe Print', 'Bradley Hand', 'Chalkboard SE', cursive",
};
const TEXT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 54, 64, 80, 96];
const HIGHLIGHTS = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8"];
const ALIGNS = ["left", "center", "right"];
const MIN_BOX = 40;           // largeur minimale d'un cadre de texte
const REMEMBERED = ["fontFamily", "bold", "italic", "underline", "align", "highlight"]; // repris pour le texte suivant

// "ink" = l'encre par défaut : noire en thème clair, blanche en thème sombre (l'ancien tableau
// enregistrait du noir pur, invisible sur fond sombre)
const INK = "ink";
const PRESET_COLORS = [INK, "#ef4444", "#3b82f6", "#22c55e", "#a855f7"];

// --- Géométrie des éléments (en coordonnées du tableau, 1200 × 800)
let measureCtx = null;
const measure = () => (measureCtx ||= document.createElement("canvas").getContext("2d"));
// Les anciens textes (sans champ « bold ») restent en demi-gras, comme avant
const weightOf = (s) => (s.bold == null ? 600 : s.bold ? 700 : 400);
const fontOf = (s) => `${s.italic ? "italic " : ""}${weightOf(s)} ${s.fontSize || 24}px ${FONT_FAMILIES[s.fontFamily] || FONT_FAMILIES.sans}`;
const styleOf = (s) => ({
  color: s.color || INK,
  fontSize: s.fontSize || 24,
  fontFamily: FONT_FAMILIES[s.fontFamily] ? s.fontFamily : "sans",
  bold: s.bold ?? null,
  italic: Boolean(s.italic),
  underline: Boolean(s.underline),
  align: ALIGNS.includes(s.align) ? s.align : "left",
  w: s.w ?? null,
  h: s.h ?? null,
  highlight: s.highlight ?? null,
});
// Retour à la ligne automatique dans un cadre de largeur fixe (mot par mot ; un mot trop long est coupé)
function wrapParagraph(ctx, para, maxW) {
  const out = [];
  let line = "";
  const fits = (text) => ctx.measureText(text).width <= maxW;
  for (const token of para.split(/(\s+)/)) {
    if (!token) continue;
    if (fits(line + token)) { line += token; continue; }
    if (/^\s+$/.test(token)) { out.push(line); line = ""; continue; }
    if (line.trim()) { out.push(line.replace(/\s+$/, "")); line = ""; }
    for (const ch of token) {
      if (line && !fits(line + ch)) { out.push(line); line = ch; } else line += ch;
    }
  }
  out.push(line.replace(/\s+$/, ""));
  return out;
}
function layoutText(s) {
  const ctx = measure();
  ctx.font = fontOf(s);
  const size = s.fontSize || 24;
  const maxW = s.w ? Math.max(MIN_BOX, s.w) : null;
  const texts = [];
  String(s.text || "").split("\n").forEach((para) => {
    if (maxW) texts.push(...wrapParagraph(ctx, para, maxW));
    else texts.push(para);
  });
  const lines = texts.map((text) => ({ text, w: ctx.measureText(text).width }));
  const lineH = size * LINE_HEIGHT;
  const height = lines.length * lineH;
  // Le cadre peut être agrandi en hauteur (h) ; il n'est jamais plus petit que le texte qu'il contient
  return { lines, size, lineH, width: maxW || Math.max(size / 2, ...lines.map((l) => l.w)), height, boxHeight: Math.max(height, s.h || 0) };
}
// Hauteur à enregistrer : seulement si le cadre est plus haut que son texte (sinon hauteur automatique)
function fitHeight(s) {
  if (!s.h) return null;
  const h = Math.round(Math.min(800, s.h));
  return h > layoutText({ ...s, h: null }).height + 1 ? h : null;
}
function boxOf(s) {
  if (s.tool === "text") {
    const layout = layoutText(s);
    return { x: s.x, y: s.y, w: layout.width, h: layout.boxHeight };
  }
  const pts = s.points || [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]); y1 = Math.max(y1, pts[i + 1]);
  }
  const r = (s.width || 6) / 2;
  return { x: x0 - r, y: y0 - r, w: x1 - x0 + 2 * r, h: y1 - y0 + 2 * r };
}
const distToSegment = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};
function hits(s, x, y) {
  const b = boxOf(s);
  const margin = s.tool === "text" ? 8 : Math.max((s.width || 6) / 2, 3) + 8;
  if (x < b.x - margin || x > b.x + b.w + margin || y < b.y - margin || y > b.y + b.h + margin) return false;
  if (s.tool === "text") return true;
  const pts = s.points || [];
  if (pts.length === 2) return Math.hypot(x - pts[0], y - pts[1]) <= margin;
  for (let i = 2; i < pts.length; i += 2) {
    if (distToSegment(x, y, pts[i - 2], pts[i - 1], pts[i], pts[i + 1]) <= margin) return true;
  }
  return false;
}
// Un texte reste dans le tableau ; un trait peut déborder (il est simplement coupé à l'affichage)
const clampText = (s, dx, dy) => ({
  dx: Math.max(0, Math.min(CANVAS_WIDTH - 20, Math.round(s.x + dx))) - s.x,
  dy: Math.max(0, Math.min(CANVAS_HEIGHT - 20, Math.round(s.y + dy))) - s.y,
});
const translated = (s, dx, dy) => (s.tool === "text"
  ? { ...s, x: s.x + dx, y: s.y + dy }
  : { ...s, points: (s.points || []).map((v, i) => Math.round(v + (i % 2 ? dy : dx))) });

const nextSize = (size, dir) => (dir > 0
  ? TEXT_SIZES.find((v) => v > size) ?? TEXT_SIZES[TEXT_SIZES.length - 1]
  : [...TEXT_SIZES].reverse().find((v) => v < size) ?? TEXT_SIZES[0]);

// Bouton de la barre de mise en forme (ne prend pas le focus : la saisie en cours reste ouverte)
function FmtButton({ active, onClick, label, wide, children }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={active === undefined ? undefined : active}
      className={`h-9 ${wide ? "px-2 gap-1" : "w-9"} inline-flex items-center justify-center rounded-lg shrink-0 transition-colors ${active ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/25 dark:text-indigo-200" : "text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-ink-800"}`}>
      {children}
    </button>
  );
}
const FmtSep = () => <span aria-hidden="true" className="w-px h-6 bg-gray-200 dark:bg-ink-700 mx-0.5 shrink-0" />;
function FmtMenu({ up, children }) {
  return (
    <div role="menu" className={`absolute left-0 z-10 ${up ? "bottom-full mb-1" : "top-full mt-1"} min-w-full max-h-64 overflow-auto rounded-xl bg-white dark:bg-ink-900 shadow-xl ring-1 ring-gray-200 dark:ring-ink-700 p-1`}>
      {children}
    </div>
  );
}
function FmtItem({ active, onClick, style, children }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={Boolean(active)} onClick={onClick} style={style}
      className={`w-full text-left whitespace-nowrap px-3 py-1.5 rounded-lg text-sm ${active ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200 font-semibold" : "text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-ink-800"}`}>
      {children}
    </button>
  );
}

export default function Whiteboard() {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { user } = useAuth();

  const boardId = new URLSearchParams(location.search).get("sessionId");
  const isGroupBoard = /^grp-[A-Za-z0-9]+$/.test(boardId || "");
  const groupId = isGroupBoard ? boardId.slice(4) : null;
  const members = isGroupBoard ? null : pairMembers(boardId);
  // Tableau de groupe : undefined = en chargement, null = pas membre / groupe introuvable
  const [group, setGroup] = useState(undefined);
  useEffect(() => {
    if (!groupId || !user?.uid) return;
    return onSnapshot(doc(db, "groups", groupId),
      (snap) => setGroup(snap.exists() && readGroup(snap).members.includes(user.uid) ? readGroup(snap) : null),
      () => setGroup(null));
  }, [groupId, user?.uid]);
  const isValidBoard = isGroupBoard ? Boolean(group) : Boolean(members && user?.uid && members.includes(user.uid));
  // Fermer : retour à la conversation avec ce binôme (ou au groupe), pas à la liste
  const partnerUid = members?.find((uid) => uid !== user?.uid);
  const closeTo = isGroupBoard ? `/Groups?id=${groupId}` : partnerUid ? `/Messages?chat=${encodeURIComponent(partnerUid)}` : "/Messages";

  const canvasRef = useRef(null);
  const areaRef = useRef(null);
  const [fitWidth, setFitWidth] = useState(null);           // largeur affichée du tableau (px écran)
  const [tool, setTool] = useState("pen");
  const [color, setColor] = useState(INK);
  const [lineWidth, setLineWidth] = useState(BRUSH_SIZES[1]);
  const [isCustomColorOpen, setIsCustomColorOpen] = useState(false);
  // Saisie de texte : nouveau texte (editId null) ou modification d'un texte existant
  // style : mise en forme de la zone en cours (voir styleOf)
  const [textInput, setTextInput] = useState({ visible: false, x: 0, y: 0, text: "", editId: null, style: null });
  // Mise en forme reprise pour le prochain texte (comme dans un traitement de texte)
  const [textStyle, setTextStyle] = useState({ fontFamily: "sans", bold: false, italic: false, underline: false, align: "left", highlight: null });
  const [textSize, setTextSize] = useState(24);
  const [openMenu, setOpenMenu] = useState(null);         // menu ouvert de la barre de mise en forme
  const [resizing, setResizing] = useState(null);          // { id, patch: { x, y, w, h } } : cadre de texte en cours de redimensionnement
  const resizeRef = useRef(null);
  const textInputRef = useRef(null);
  const isFinalizingRef = useRef(false);
  const skipBlurRef = useRef(false);
  const [selectedId, setSelectedId] = useState(null);

  const [savedStrokes, setStrokes] = useState([]);
  // Modifications pas encore revenues de la base : affichées tout de suite (sinon l'élément
  // déplacé ou redimensionné revenait un instant à son ancienne place)
  const [pending, setPending] = useState({});
  const strokes = useMemo(() => (Object.keys(pending).length
    ? savedStrokes.map((s) => (pending[s.id] ? { ...s, ...pending[s.id] } : s))
    : savedStrokes), [savedStrokes, pending]);
  useEffect(() => {
    // Retirer ce que la base a bien enregistré
    setPending((p) => {
      const ids = Object.keys(p);
      if (!ids.length) return p;
      const next = { ...p };
      ids.forEach((id) => {
        const s = savedStrokes.find((x) => x.id === id);
        if (!s || Object.keys(p[id]).every((k) => JSON.stringify(s[k] ?? null) === JSON.stringify(p[id][k] ?? null))) delete next[id];
      });
      return Object.keys(next).length === ids.length ? p : next;
    });
  }, [savedStrokes]);
  // Mes actions de la séance (sur cet appareil), pour Défaire / Refaire :
  // { page, kind: "add" | "update" | "delete", id, data?, before?, after? }
  const [history, setHistory] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  useEffect(() => { setHistory([]); setRedoStack([]); setSelectedId(null); }, [boardId]);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  // Valeurs à jour pour les écouteurs de la base (page affichée, éléments)
  const pageRef = useRef(0);
  pageRef.current = page;
  const strokesRef = useRef([]);
  strokesRef.current = strokes;
  const seenRemovalRef = useRef(undefined);                // dernière suppression de page déjà prise en compte
  const [pageRemoval, setPageRemoval] = useState(null);    // { id, page, by } : suppression de page à appliquer ici
  const [backgrounds, setBackgrounds] = useState({});      // { numéro de page: URL de l'image }
  const [importing, setImporting] = useState(null);        // { done, total } pendant un import
  const pdfInputRef = useRef(null);
  const [legacyImage, setLegacyImage] = useState(null);   // ancien format (image entière)
  const drawingRef = useRef(null);                         // trait en cours : { tool, color, width, points }
  const pointerRef = useRef(null);                         // doigt / stylet / souris en cours
  const pointerTypeRef = useRef(null);
  const touchesRef = useRef(new Map());                    // doigts posés sur le tableau (pincement)
  const pinchRef = useRef(null);                           // pincement / déplacement à deux doigts en cours
  const anchorRef = useRef(null);                          // point du tableau à garder sous les doigts
  const scrollRef = useRef(null);
  const boardRef = useRef(null);
  const gestureRef = useRef(null);                         // ce que fait le pointeur appuyé
  const [moving, setMoving] = useState(null);              // { id, dx, dy } : élément en cours de déplacement
  const previewRef = useRef(null);                         // cercle qui montre la taille du stylo / de la gomme

  const [isDarkMode, setIsDarkMode] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const observer = new MutationObserver(() => setIsDarkMode(document.documentElement.classList.contains("dark")));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  const [savedColors, setSavedColors] = useState(() => {
    try { return JSON.parse(localStorage.getItem("buddyetude_saved_colors") || "[]"); } catch { return []; }
  });

  const background = backgrounds[page] || null;
  // Encre blanche en thème sombre, sauf sur un fond (page de PDF, toujours claire)
  const lightInk = isDarkMode && !background;
  const resolveColor = useCallback((c) => (c === INK ? (lightInk ? "#ffffff" : "#09090b") : c), [lightInk]);

  // Pas un de nos binômes / pas membre du groupe : retour
  useEffect(() => {
    if (!user) return;
    if (isGroupBoard ? group === null : !isValidBoard) navigate(isGroupBoard ? "/Groups" : "/Messages", { replace: true });
  }, [user, isGroupBoard, group, isValidBoard, navigate]);

  // Le tableau tient entièrement dans l'espace disponible (avant, sur un écran peu haut, le haut
  // était coupé et inaccessible, et la barre d'outils cachait le bas)
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setFitWidth(Math.max(200, Math.floor(Math.min(CANVAS_WIDTH, width, height * (CANVAS_WIDTH / CANVAS_HEIGHT)))));
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [isValidBoard]);
  // Zoom (boutons, pincement à deux doigts, Ctrl + molette) : le tableau s'agrandit et se déplace
  // dans sa zone (défilement). Sur téléphone, le tableau entier ne fait que quelques centimètres de haut.
  const [zoom, setZoom] = useState(1);
  const scale = ((fitWidth || CANVAS_WIDTH) * zoom) / CANVAS_WIDTH;
  // Résolution du dessin : suit l'écran et le zoom, pour un texte net même agrandi
  const [dpr] = useState(() => (typeof window !== "undefined" && window.devicePixelRatio) || 1);
  const res = Math.min(2.5, Math.max(1, Math.round(dpr * scale * 2) / 2));

  // --- Lecture : document du tableau (création au premier passage) + éléments en temps réel
  useEffect(() => {
    if (!isValidBoard) return;
    const boardRef = doc(db, "whiteboards", boardId);
    seenRemovalRef.current = undefined;

    getDoc(boardRef).then((snap) => {
      if (!snap.exists()) {
        return setDoc(boardRef, isGroupBoard
          ? { group_id: groupId, pageCount: 1, createdAt: serverTimestamp() }
          : { participants: [...members].sort(), pageCount: 1, createdAt: serverTimestamp() });
      }
    }).catch((error) => {
      console.error("Tableau inaccessible:", error);
      toast.error(t('whiteboard.saveError'));
    });

    const unsubBoard = onSnapshot(boardRef, (snap) => {
      const data = snap.exists() ? snap.data() : {};
      setPageCount(Math.max(1, data.pageCount || 1));
      // Fonds : uniquement des images de notre stockage (un autre membre pouvait en faire charger d'ailleurs)
      setBackgrounds(Object.fromEntries(Object.entries(data.backgrounds || {}).filter(([, url]) => isSafeFileUrl(url))));
      // Page supprimée par un autre membre : la première lecture sert de point de départ
      const rm = data.pageRemoval || null;
      if (seenRemovalRef.current === undefined) seenRemovalRef.current = rm?.id || null;
      else if (rm?.id && rm.id !== seenRemovalRef.current) {
        seenRemovalRef.current = rm.id;
        setPageRemoval(rm);
      }
      const image = /^data:image\//.test(data.image || "") ? data.image : null;
      if (!image) { setLegacyImage(null); return; }
      const img = new Image();
      img.onload = () => setLegacyImage(img);
      img.src = image;
    }, () => {});

    const unsubStrokes = onSnapshot(
      query(collection(db, "whiteboards", boardId, "strokes"), orderBy("createdAt")),
      (snap) => setStrokes(snap.docs.map(readStroke).filter(Boolean)),
      (error) => {
        console.error("Erreur de lecture du tableau:", error);
        toast.error(t('whiteboard.saveError'));
      }
    );
    return () => { unsubBoard(); unsubStrokes(); };
  }, [boardId, isValidBoard, t]);

  // --- Dessin
  const drawStroke = useCallback((ctx, s) => {
    if (s.tool === "text") {
      const layout = layoutText(s);
      const align = ALIGNS.includes(s.align) ? s.align : "left";
      const offset = (lw) => (align === "center" ? (layout.width - lw) / 2 : align === "right" ? layout.width - lw : 0);
      const lead = (layout.lineH - layout.size) / 2; // le texte est centré dans sa ligne, comme dans la zone de saisie
      ctx.globalCompositeOperation = "source-over";
      if (s.highlight) {
        ctx.fillStyle = s.highlight;
        layout.lines.forEach((l, i) => { if (l.w) ctx.fillRect(s.x + offset(l.w) - 3, s.y + i * layout.lineH, l.w + 6, layout.lineH); });
      }
      // Encre sur un surlignage clair : toujours foncée (l'encre blanche du thème sombre serait illisible)
      ctx.fillStyle = s.highlight && (s.color || INK) === INK ? "#09090b" : resolveColor(s.color || INK);
      ctx.font = fontOf(s);
      ctx.textBaseline = "top";
      layout.lines.forEach((l, i) => {
        const lx = s.x + offset(l.w), ly = s.y + i * layout.lineH + lead;
        ctx.fillText(l.text, lx, ly);
        if (s.underline && l.w) ctx.fillRect(lx, ly + layout.size * 0.93, l.w, Math.max(1, layout.size / 14));
      });
      return;
    }
    const pts = s.points || [];
    if (pts.length < 2) return;
    ctx.globalCompositeOperation = s.tool === "eraser" ? "destination-out" : "source-over";
    ctx.strokeStyle = s.tool === "eraser" ? "rgba(0,0,0,1)" : resolveColor(s.color);
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = s.tool === "eraser" ? s.width * 4 : s.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (pts.length === 2) {
      // Simple clic : un point
      ctx.beginPath();
      ctx.arc(pts[0], pts[1], ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  }, [resolveColor]);

  const pageStrokes = useMemo(() => strokes.filter((s) => (s.page || 0) === page), [strokes, page]);
  const editingId = textInput.visible ? textInput.editId : null;

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    // Le dessin est toujours en unités du tableau (1200 × 800), quelle que soit la résolution
    ctx.setTransform(canvas.width / CANVAS_WIDTH, 0, 0, canvas.height / CANVAS_HEIGHT, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    if (legacyImage && page === 0) ctx.drawImage(legacyImage, 0, 0);
    pageStrokes.forEach((s) => {
      if (s.id === editingId) return; // le texte en cours de modification est affiché dans la zone de saisie
      let shown = moving && s.id === moving.id ? translated(s, moving.dx, moving.dy) : s;
      if (resizing && s.id === resizing.id) shown = { ...shown, ...resizing.patch };
      drawStroke(ctx, shown);
    });
    // Le trait en cours est redessiné par-dessus : un trait du binôme reçu pendant qu'on dessine
    // ne l'efface plus
    if (drawingRef.current) drawStroke(ctx, drawingRef.current);
  }, [pageStrokes, legacyImage, page, drawStroke, moving, resizing, editingId]);

  // res : changer la taille du canvas l'efface, on redessine
  useEffect(() => { redraw(); }, [redraw, res]);

  const getPoint = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - rect.left) * (CANVAS_WIDTH / rect.width)),
      y: Math.round((e.clientY - rect.top) * (CANVAS_HEIGHT / rect.height)),
    };
  };

  // --- Écritures + historique (Défaire / Refaire)
  const strokeDoc = useCallback((id) => doc(db, "whiteboards", boardId, "strokes", id), [boardId]);
  const saveError = useCallback((error) => {
    console.error("Erreur de synchronisation du tableau:", error);
    toast.error(t('whiteboard.saveError'));
  }, [t]);
  // Une nouvelle action : on ne peut plus « refaire » ce qui avait été défait sur cette page (comme partout)
  const record = useCallback((entry) => {
    setHistory((h) => [...h.slice(-199), entry]);
    setRedoStack((stack) => (stack.length ? stack.filter((r) => r.page !== entry.page) : stack));
  }, []);

  const exists = (id) => strokesRef.current.some((x) => x.id === id);
  const createStroke = (stroke) => {
    const ref = doc(collection(db, "whiteboards", boardId, "strokes"));
    record({ page, kind: "add", id: ref.id });
    setDoc(ref, { ...stroke, page, uid: user.uid, createdAt: serverTimestamp() }).catch(saveError);
  };
  const updateStroke = (s, after) => {
    setPending((p) => ({ ...p, [s.id]: { ...p[s.id], ...after } }));
    // Écriture refusée (hors ligne trop longtemps, règles) : on finit par revenir à la base
    setTimeout(() => setPending((p) => { if (!p[s.id]) return p; const next = { ...p }; delete next[s.id]; return next; }), 8000);
    const before = {};
    Object.keys(after).forEach((k) => { before[k] = s[k] ?? FIELD_DEFAULTS[k]; });
    record({ page: s.page || 0, kind: "update", id: s.id, before, after });
    // Refus parce que l'élément vient d'être supprimé par un autre membre : rien à signaler
    updateDoc(strokeDoc(s.id), after).catch((error) => { if (exists(s.id)) saveError(error); });
  };
  const removeStroke = (s) => {
    const { id, ...data } = s;
    record({ page: s.page || 0, kind: "delete", id, data });
    deleteDoc(strokeDoc(id)).catch(saveError);
  };
  // Remettre un élément supprimé : même identifiant et même date, il reprend sa place exacte
  // (au-dessus ou en dessous des autres) ; les règles demandent qu'il soit à mon nom
  const restore = (id, data) => setDoc(strokeDoc(id), { ...data, uid: user.uid, createdAt: data.createdAt || serverTimestamp() });

  const myLastStroke = useMemo(() => [...pageStrokes].reverse().find((s) => s.uid === user?.uid), [pageStrokes, user?.uid]);
  const canUndo = history.some((h) => h.page === page) || Boolean(myLastStroke);
  const canRedo = redoStack.some((r) => r.page === page);

  const undo = async () => {
    const index = history.map((h) => h.page).lastIndexOf(page);
    let entry = index >= 0 ? history[index] : null;
    if (index >= 0) setHistory((h) => h.filter((_, i) => i !== index));
    if (!entry) {
      // Rien dans l'historique de la séance : on retire mon dernier trait de la page (comme avant)
      if (!myLastStroke) return;
      entry = { page, kind: "add", id: myLastStroke.id };
    }
    setSelectedId(null);
    try {
      if (entry.kind === "add") {
        const current = strokes.find((s) => s.id === entry.id);
        if (!current) return;
        const { id, ...data } = current;
        await deleteDoc(strokeDoc(id));
        setRedoStack((stack) => [...stack, { ...entry, data }]);
      } else if (entry.kind === "update") {
        // Élément supprimé entre-temps (par un autre membre) : plus rien à défaire dessus
        if (!exists(entry.id)) return;
        await updateDoc(strokeDoc(entry.id), entry.before);
        setRedoStack((stack) => [...stack, entry]);
      } else {
        await restore(entry.id, entry.data);
        setRedoStack((stack) => [...stack, entry]);
      }
    } catch (error) {
      if (!exists(entry.id) && entry.kind !== "delete") return;
      saveError(error);
    }
  };

  const redo = async () => {
    const index = redoStack.map((r) => r.page).lastIndexOf(page);
    if (index < 0) return;
    const entry = redoStack[index];
    setRedoStack((stack) => stack.filter((_, i) => i !== index));
    setSelectedId(null);
    try {
      if (entry.kind === "add") await restore(entry.id, entry.data);
      else if (entry.kind === "update") { if (!exists(entry.id)) return; await updateDoc(strokeDoc(entry.id), entry.after); }
      else await deleteDoc(strokeDoc(entry.id));
      setHistory((h) => [...h, entry]);
    } catch (error) {
      saveError(error);
    }
  };

  // --- Texte
  const openTextEditor = (next) => {
    // flushSync + focus dans le même geste : sur téléphone, le clavier ne s'ouvre que si le champ
    // reçoit le focus pendant le toucher (et rien de ce qui est tapé n'est perdu)
    skipBlurRef.current = false;
    flushSync(() => setTextInput({ visible: true, ...next }));
    const el = textInputRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };
  const editText = (s) => {
    setSelectedId(null);
    setOpenMenu(null);
    // origin : l'état au début de la modification. À la fin, seul ce que J'AI changé est enregistré
    // (un déplacement ou une mise en forme faits entre-temps par un autre membre sont gardés)
    openTextEditor({ x: s.x, y: s.y, text: s.text || "", editId: s.id, style: styleOf(s), origin: { x: s.x, y: s.y, text: s.text || "", style: styleOf(s) } });
  };
  const newTextStyle = () => ({ ...textStyle, color, fontSize: textSize, w: null, h: null });
  const closeTextInput = () => {
    skipBlurRef.current = true;
    setOpenMenu(null);
    setTextInput({ visible: false, x: 0, y: 0, text: "", editId: null, style: null });
  };

  const finalizeText = () => {
    if (!textInput.visible || isFinalizingRef.current) return;
    isFinalizingRef.current = true;
    try {
      const text = textInput.text.replace(/\s+$/, "").replace(/^\n+/, "").slice(0, MAX_TEXT);
      const style = textInput.style || newTextStyle();
      const createText = () => {
        const fields = { ...style, h: fitHeight({ ...style, text }) };
        if (fields.w == null) delete fields.w;
        if (fields.h == null) delete fields.h;
        if (fields.highlight == null) delete fields.highlight;
        createStroke({ tool: "text", text, x: textInput.x, y: textInput.y, ...fields });
      };
      if (textInput.editId) {
        const original = strokes.find((s) => s.id === textInput.editId);
        const origin = textInput.origin || (original && { x: original.x, y: original.y, text: original.text || "", style: styleOf(original) });
        if (!original) {
          // Supprimé par un autre membre pendant la modification : ce que j'ai tapé n'est pas perdu
          if (text.trim() && origin && text !== origin.text) createText();
        } else if (!text.trim()) removeStroke(original);   // texte vidé : il est supprimé
        else {
          const current = styleOf(original);
          const after = {};
          if (text !== origin.text && text !== original.text) after.text = text;
          // Cadre agrandi par la gauche ou par le haut : le texte a bougé (sinon, on garde la position
          // actuelle : un autre membre a pu le déplacer pendant que j'écrivais)
          if (textInput.x !== origin.x) after.x = textInput.x;
          if (textInput.y !== origin.y) after.y = textInput.y;
          const finalStyle = { ...style, h: fitHeight({ ...style, text }) };
          const originH = fitHeight({ ...origin.style, text: origin.text });
          Object.keys(current).forEach((k) => {
            const was = k === "h" ? originH : origin.style[k];
            if (finalStyle[k] !== was && finalStyle[k] !== current[k]) after[k] = finalStyle[k];
          });
          // Texte modifié : sa hauteur automatique suit
          if ("text" in after && !("h" in after) && (current.h ?? null) !== (finalStyle.h ?? null)) after.h = finalStyle.h;
          if (Object.keys(after).length) updateStroke(original, after);
        }
      } else if (text.trim()) createText();
    } finally {
      closeTextInput();
      isFinalizingRef.current = false;
    }
  };

  // Supprimer le texte en cours de saisie : un texte existant est effacé (Défaire le remet),
  // un nouveau texte est simplement abandonné
  const deleteEditingText = () => {
    if (!textInput.visible) return;
    const original = textInput.editId && strokes.find((s) => s.id === textInput.editId);
    closeTextInput();
    if (original) removeStroke(original);
  };

  // --- Pointeur (souris, doigt, stylet) : capturé sur le tableau, un trait continue même si on
  // déborde un instant du cadre
  const showPreview = (e) => {
    const el = previewRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;
    if ((tool !== "pen" && tool !== "eraser") || e.pointerType === "touch") { el.style.display = "none"; return; }
    const rect = canvas.getBoundingClientRect();
    const d = Math.max(6, (tool === "eraser" ? lineWidth * 4 : lineWidth) * (rect.width / CANVAS_WIDTH));
    el.style.display = "block";
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.transform = `translate(${e.clientX - rect.left - d / 2}px, ${e.clientY - rect.top - d / 2}px)`;
  };
  const hidePreview = () => { if (previewRef.current) previewRef.current.style.display = "none"; };
  useEffect(hidePreview, [tool]);

  // Élément sous le point (le plus récent d'abord : c'est celui qui est dessiné au-dessus).
  // Les coups de gomme ne se sélectionnent pas.
  const itemAt = (x, y, textsOnly) => {
    for (let i = pageStrokes.length - 1; i >= 0; i--) {
      const s = pageStrokes[i];
      if (s.tool === "eraser" || (textsOnly && s.tool !== "text")) continue;
      if (hits(s, x, y)) return s;
    }
    return null;
  };

  const endGesture = () => {
    const g = gestureRef.current;
    gestureRef.current = null;
    if (!g) return;
    if (g.kind === "draw") {
      const current = drawingRef.current;
      drawingRef.current = null;
      if (current) createStroke({ ...current, points: [...current.points] });
    } else if (g.kind === "drag") {
      const s = strokes.find((x) => x.id === g.id);
      if (g.moved && s) {
        const { dx, dy } = s.tool === "text" ? clampText(s, g.dx, g.dy) : { dx: g.dx, dy: g.dy };
        if (dx || dy) {
          const moved = translated(s, dx, dy);
          updateStroke(s, s.tool === "text" ? { x: moved.x, y: moved.y } : { points: moved.points });
        }
      } else if (s && s.tool === "text" && (tool === "text" || g.wasSelected)) {
        // Clic sur un texte (outil Texte, ou texte déjà sélectionné) : on le modifie
        editText(s);
      }
      setMoving(null);
    } else if (g.kind === "newText") {
      openTextEditor({ x: g.x, y: g.y, text: "", editId: null, style: newTextStyle() });
    }
  };

  // --- Zoom : garder un point du tableau sous les doigts (ou au centre) pendant qu'on zoome
  const applyAnchor = () => {
    const a = anchorRef.current, board = boardRef.current, sc = scrollRef.current;
    if (!a || !board || !sc) return;
    const r = board.getBoundingClientRect();
    sc.scrollLeft += r.left - (a.cx - a.fx * r.width);
    sc.scrollTop += r.top - (a.cy - a.fy * r.height);
  };
  const anchorAt = (cx, cy) => {
    const r = boardRef.current.getBoundingClientRect();
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    return { fx: clamp01((cx - r.left) / r.width), fy: clamp01((cy - r.top) / r.height), cx, cy };
  };
  const clampZoom = (z) => { const v = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z)); return v < 1.04 ? 1 : Math.round(v * 100) / 100; };
  const zoomAt = (cx, cy, next) => {
    if (!boardRef.current) return;
    anchorRef.current = anchorAt(cx, cy);
    flushSync(() => setZoom(clampZoom(next)));
    applyAnchor();
  };
  const zoomBy = (factor) => {
    const sc = scrollRef.current;
    if (!sc) return;
    const r = sc.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, zoom * factor);
  };
  const zoomLive = useRef(zoom);
  zoomLive.current = zoom;
  // Ctrl + molette (et pincement sur un pavé tactile) : zoom du tableau et non de la page
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) return undefined;
    const onWheel = (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, zoomLive.current * Math.exp(-e.deltaY / 300));
    };
    sc.addEventListener("wheel", onWheel, { passive: false });
    return () => sc.removeEventListener("wheel", onWheel);
  });
  const touchPair = () => {
    const [a, b] = [...touchesRef.current.values()];
    return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  };
  // Deuxième doigt : le geste du premier (trait commencé, déplacement) est annulé, on passe au
  // pincement (zoom) et au déplacement du tableau à deux doigts
  const startPinch = () => {
    const g = gestureRef.current;
    gestureRef.current = null;
    pointerRef.current = null;
    if (g?.kind === "draw") { drawingRef.current = null; redraw(); }
    if (g?.kind === "drag") setMoving(null);
    const p = touchPair();
    pinchRef.current = { d0: p.d, z0: zoom, ...anchorAt(p.cx, p.cy) };
  };

  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.pointerType === "touch") {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinchRef.current) return;
      // Deux doigts (et pas un stylet en train d'écrire, dont la paume touche l'écran) : zoom
      if (touchesRef.current.size === 2 && pointerTypeRef.current !== "pen" && !textInput.visible) {
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
        startPinch();
        return;
      }
    }
    // Un autre pointeur (paume) n'interrompt pas le geste en cours. Même pointeur : son
    // relâchement a été perdu, on termine proprement le geste précédent.
    if (pointerRef.current != null && pointerRef.current !== e.pointerId) return;
    if (pointerRef.current === e.pointerId) endGesture();
    pointerRef.current = e.pointerId;
    pointerTypeRef.current = e.pointerType;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
    setIsCustomColorOpen(false);
    setOpenMenu(null);
    const { x, y } = getPoint(e);

    // Un clic à côté d'une saisie en cours la valide, sans rien commencer d'autre
    if (textInput.visible) { finalizeText(); return; }

    if (tool === "select" || tool === "text") {
      const hit = itemAt(x, y, tool === "text");
      if (hit) {
        gestureRef.current = { kind: "drag", id: hit.id, sx: x, sy: y, dx: 0, dy: 0, moved: false, wasSelected: selectedId === hit.id };
        setSelectedId(hit.id);
        return;
      }
      setSelectedId(null);
      if (tool === "text") gestureRef.current = { kind: "newText", x, y };
      return;
    }
    setSelectedId(null);
    drawingRef.current = { tool, color, width: lineWidth, points: [x, y] };
    gestureRef.current = { kind: "draw" };
    redraw();
  };

  const onPointerMove = (e) => {
    if (e.pointerType === "touch" && touchesRef.current.has(e.pointerId)) {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p = pinchRef.current;
      if (p) {
        if (touchesRef.current.size < 2) return;
        const now = touchPair();
        anchorRef.current = { fx: p.fx, fy: p.fy, cx: now.cx, cy: now.cy };
        const next = clampZoom(p.z0 * (now.d / p.d0));
        if (next !== zoom) flushSync(() => setZoom(next));
        applyAnchor();
        return;
      }
    }
    showPreview(e);
    const canvas = canvasRef.current;
    if (pointerRef.current == null && (tool === "select" || tool === "text")) {
      // Curseur « déplacer » au survol d'un élément déplaçable
      const { x, y } = getPoint(e);
      canvas.style.cursor = itemAt(x, y, tool === "text") ? "move" : "";
    }
    if (e.pointerId !== pointerRef.current) return;
    const g = gestureRef.current;
    if (!g) return;
    const { x, y } = getPoint(e);
    if (g.kind === "drag") {
      g.dx = x - g.sx;
      g.dy = y - g.sy;
      if (!g.moved && Math.hypot(g.dx, g.dy) < DRAG_THRESHOLD) return;
      g.moved = true;
      setMoving({ id: g.id, dx: g.dx, dy: g.dy });
      return;
    }
    if (g.kind !== "draw") return;
    const current = drawingRef.current;
    if (!current) return;
    const pts = current.points;
    const lx = pts[pts.length - 2], ly = pts[pts.length - 1];
    if (Math.hypot(x - lx, y - ly) < MIN_DISTANCE) return;
    pts.push(x, y);
    // Dessin incrémental (le dernier segment) pour rester fluide
    drawStroke(canvas.getContext("2d"), { ...current, points: [lx, ly, x, y] });
    // Trait très long : on l'enregistre et on en commence un nouveau (taille max d'un document)
    if (pts.length >= MAX_POINTS) {
      createStroke({ ...current, points: [...pts] });
      drawingRef.current = { ...current, points: [x, y] };
    }
  };

  const onPointerEnd = (e) => {
    if (e.pointerType === "touch") {
      touchesRef.current.delete(e.pointerId);
      // Fin du pincement quand un doigt se lève ; l'autre doigt ne dessine pas
      if (pinchRef.current) { if (touchesRef.current.size < 2) pinchRef.current = null; return; }
    }
    if (e.pointerId !== pointerRef.current) return;
    pointerRef.current = null;
    pointerTypeRef.current = null;
    endGesture();
  };

  // Double-clic sur un texte (souris) : le modifier, quel que soit l'outil de sélection
  const onDoubleClick = (e) => {
    if (tool !== "select" && tool !== "text") return;
    const { x, y } = getPoint(e);
    const hit = itemAt(x, y, true);
    if (hit && !textInput.visible) editText(hit);
  };

  // --- Élément sélectionné : couleur, taille, suppression
  const selected = selectedId ? pageStrokes.find((s) => s.id === selectedId) : null;
  useEffect(() => { if (selectedId && !selected) setSelectedId(null); }, [selectedId, selected]);

  // Mise en forme du texte : s'applique à la zone en cours de saisie, sinon au texte sélectionné, sinon
  // au prochain texte. Elle est aussi retenue pour les textes suivants.
  const textContext = textInput.visible || selected?.tool === "text" || tool === "text";
  const fmt = textInput.visible && textInput.style ? textInput.style
    : selected?.tool === "text" ? styleOf(selected) : newTextStyle();
  const applyTextStyle = (patch) => {
    const remember = {};
    REMEMBERED.forEach((k) => { if (k in patch) remember[k] = patch[k]; });
    if (Object.keys(remember).length) setTextStyle((st) => ({ ...st, ...remember }));
    if ("fontSize" in patch) setTextSize(patch.fontSize);
    if ("color" in patch) setColor(patch.color);
    if (textInput.visible) {
      setTextInput((ti) => ({ ...ti, style: { ...(ti.style || newTextStyle()), ...patch } }));
      return;
    }
    if (selected?.tool === "text") {
      const current = styleOf(selected);
      const after = {};
      Object.keys(patch).forEach((k) => { if (patch[k] !== current[k]) after[k] = patch[k]; });
      if (Object.keys(after).length) updateStroke(selected, after);
    }
  };
  const toggle = (key) => applyTextStyle({ [key]: !(fmt[key] === true) });

  const pickColor = (c) => {
    if (tool === "eraser") setTool("pen");
    if (textContext) { applyTextStyle({ color: c }); return; }
    setColor(c);
    if (selected && c !== (selected.color || INK)) updateStroke(selected, { color: c });
  };
  const pickSize = (size) => {
    setLineWidth(size);
    if (textContext) { applyTextStyle({ fontSize: FONT_SIZES[size] }); return; }
    if (selected && size !== selected.width) updateStroke(selected, { width: size });
  };

  // Cadre de texte redimensionnable comme dans un traitement de texte : poignées sur les 4 côtés et
  // les 4 coins (zone en cours de saisie ou texte sélectionné). Largeur : retour à la ligne
  // automatique ; hauteur : jamais plus petite que le texte. Par la gauche ou le haut, le cadre
  // s'agrandit de ce côté (le texte bouge, le bord opposé reste en place).
  const startResize = (e, kind, edge) => {
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
    const source = kind === "edit"
      ? { ...textInput.style, text: textInput.text || t('whiteboard.textPlaceholder'), x: textInput.x, y: textInput.y }
      : selected;
    const layout = layoutText(source);
    resizeRef.current = {
      kind, edge, id: kind === "edit" ? null : selected.id, source,
      startX: e.clientX, startY: e.clientY,
      x0: source.x, y0: source.y, w0: source.w || layout.width, h0: layout.boxHeight, patch: null,
    };
  };
  const moveResize = (e) => {
    const r = resizeRef.current;
    if (!r) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const k = CANVAS_WIDTH / rect.width;
    const dx = (e.clientX - r.startX) * k, dy = (e.clientY - r.startY) * k;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const patch = {};
    if (r.edge.includes("e")) patch.w = Math.round(clamp(r.w0 + dx, MIN_BOX, CANVAS_WIDTH - r.x0));
    if (r.edge.includes("w")) {
      patch.w = Math.round(clamp(r.w0 - dx, MIN_BOX, r.x0 + r.w0));
      patch.x = Math.round(r.x0 + r.w0 - patch.w);
    }
    const minH = (r.source.fontSize || 24) * LINE_HEIGHT;
    if (r.edge.includes("s")) patch.h = Math.round(clamp(r.h0 + dy, minH, CANVAS_HEIGHT - r.y0));
    if (r.edge.includes("n")) {
      // Le haut ne descend pas sous le texte : il faudrait le couper
      const contentH = layoutText({ ...r.source, ...patch, h: null }).height;
      patch.h = Math.round(clamp(r.h0 - dy, contentH, r.y0 + r.h0));
      patch.y = Math.round(r.y0 + r.h0 - patch.h);
    }
    r.patch = patch;
    if (r.kind === "edit") {
      const { x, y, ...style } = patch;
      setTextInput((ti) => ({ ...ti, ...(x !== undefined && { x }), ...(y !== undefined && { y }), style: { ...ti.style, ...style } }));
    } else setResizing({ id: r.id, patch });
  };
  const endResize = () => {
    const r = resizeRef.current;
    resizeRef.current = null;
    if (!r || r.kind === "edit") return;
    setResizing(null);
    const s = strokes.find((x) => x.id === r.id);
    // Toucher une poignée sans glisser = toucher le texte sélectionné : on le modifie (sur téléphone,
    // les poignées recouvrent le début et la fin d'une ligne de texte)
    if (s && !r.patch) { if (s.tool === "text") editText(s); return; }
    if (!s || !r.patch) return;
    const next = { ...s, ...r.patch };
    if ("h" in r.patch) next.h = fitHeight(next);
    const after = {};
    ["x", "y", "w", "h"].forEach((key) => { if (key in r.patch && (next[key] ?? null) !== (s[key] ?? null)) after[key] = next[key]; });
    if (Object.keys(after).length) updateStroke(s, after);
  };
  const HANDLES = [
    ["nw", 0, 0], ["n", 50, 0], ["ne", 100, 0], ["e", 100, 50],
    ["se", 100, 100], ["s", 50, 100], ["sw", 0, 100], ["w", 0, 50],
  ];
  const HANDLE_CURSOR = { n: "cursor-ns-resize", s: "cursor-ns-resize", e: "cursor-ew-resize", w: "cursor-ew-resize", nw: "cursor-nwse-resize", se: "cursor-nwse-resize", ne: "cursor-nesw-resize", sw: "cursor-nesw-resize" };
  // frame : cadre affiché (en unités du tableau) ; padPx : marge en pixels d'écran autour du cadre
  const resizeHandles = (frame, kind, padPx = 0) => {
    const screenW = frame.w * scale + 2 * padPx, screenH = frame.h * scale + 2 * padPx;
    return (
      <div aria-hidden="true" className="absolute z-[55] pointer-events-none"
        style={{
          left: `calc(${(frame.x / CANVAS_WIDTH) * 100}% - ${padPx}px)`, top: `calc(${(frame.y / CANVAS_HEIGHT) * 100}% - ${padPx}px)`,
          width: `calc(${(frame.w / CANVAS_WIDTH) * 100}% + ${2 * padPx}px)`, height: `calc(${(frame.h / CANVAS_HEIGHT) * 100}% + ${2 * padPx}px)`,
        }}>
        {HANDLES.map(([edge, left, top]) => {
          // Cadre peu haut à l'écran (une ligne sur téléphone) : les poignées se chevaucheraient, on
          // garde gauche et droite (la largeur est ce qu'on règle le plus ; zoomer fait réapparaître les autres)
          if (screenH < 30 && edge !== "e" && edge !== "w") return null;
          if ((edge === "n" || edge === "s") && screenW < 44) return null;
          return (
            <div key={edge} data-handle={edge} title={t('whiteboard.format.resize')}
              onPointerDown={(e) => startResize(e, kind, edge)} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize}
              onLostPointerCapture={endResize} onMouseDown={(e) => e.preventDefault()}
              className={`absolute w-6 h-6 -ml-3 -mt-3 flex items-center justify-center pointer-events-auto touch-none ${HANDLE_CURSOR[edge]}`}
              style={{ left: `${left}%`, top: `${top}%` }}>
              <span className="w-2.5 h-2.5 rounded-[3px] bg-white border-2 border-indigo-500 shadow-sm" />
            </div>
          );
        })}
      </div>
    );
  };
  const deleteSelected = () => {
    if (!selected) return;
    removeStroke(selected);
    setSelectedId(null);
  };

  useEffect(() => {
    const handleKeyDown = (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") { setSelectedId(null); setOpenMenu(null); return; }
      // Ctrl+B / I / U sur un texte sélectionné
      if ((e.ctrlKey || e.metaKey) && selected?.tool === "text") {
        const key = { b: "bold", i: "italic", u: "underline" }[e.key.toLowerCase()];
        if (key) { e.preventDefault(); toggle(key); return; }
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selected) { e.preventDefault(); deleteSelected(); return; }
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      const isRedo = key === "y" || (key === "z" && e.shiftKey);
      if (key !== "z" && !isRedo) return;
      e.preventDefault();
      if (isRedo) redo();
      else undo();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  // La zone de saisie grandit avec son contenu (au cas où le navigateur passe à la ligne un peu plus tôt)
  useLayoutEffect(() => {
    const el = textInputRef.current;
    if (!el || !textInput.visible) return;
    if (el.scrollHeight > el.clientHeight + 1) el.style.height = `${el.scrollHeight}px`;
  });

  const clearBoard = async () => {
    if (!window.confirm(t(pageCount > 1 ? 'whiteboard.clearPageConfirm' : 'whiteboard.clearConfirm'))) return;
    try {
      for (let i = 0; i < pageStrokes.length; i += 450) {
        const batch = writeBatch(db);
        pageStrokes.slice(i, i + 450).forEach((s) => batch.delete(strokeDoc(s.id)));
        await batch.commit();
      }
      // Page effacée : plus rien à défaire ni à refaire dessus
      setHistory((h) => h.filter((r) => r.page !== page));
      setRedoStack((stack) => stack.filter((r) => r.page !== page));
      setSelectedId(null);
      if (legacyImage && page === 0) await setDoc(doc(db, "whiteboards", boardId), { image: null }, { merge: true });
    } catch (error) {
      saveError(error);
    }
  };

  const downloadBoard = async () => {
    const canvas = canvasRef.current;
    const temp = document.createElement("canvas");
    temp.width = canvas.width;
    temp.height = canvas.height;
    const ctx = temp.getContext("2d");
    ctx.fillStyle = lightInk ? "#1e1f20" : "#ffffff";
    ctx.fillRect(0, 0, temp.width, temp.height);
    if (background) {
      // Le fond n'est exportable que si le stockage autorise la lecture depuis le site (CORS)
      const img = await new Promise((resolve) => {
        const i = new Image();
        i.crossOrigin = "anonymous";
        i.onload = () => resolve(i);
        i.onerror = () => resolve(null);
        i.src = background;
      });
      if (img) ctx.drawImage(img, 0, 0, temp.width, temp.height);
      else toast.info(t('whiteboard.exportNoBackground'));
    }
    ctx.drawImage(canvas, 0, 0);
    const link = document.createElement("a");
    link.download = `BuddyEtude_Tableau_p${page + 1}_${new Date().toLocaleDateString().replace(/\//g, "-")}.png`;
    try {
      link.href = temp.toDataURL("image/png");
    } catch {
      toast.error(t('whiteboard.saveError'));
      return;
    }
    link.click();
  };

  // --- Pages
  const showPage = (n) => {
    drawingRef.current = null;
    gestureRef.current = null;
    setMoving(null);
    setSelectedId(null);
    closeTextInput();
    setPage(n);
  };
  const goToPage = (n) => { if (n >= 0 && n < pageCount) showPage(n); };
  // Un autre membre a supprimé une page : les pages suivantes ont remonté d'un cran. On garde le même
  // contenu à l'écran (page affichée décalée) ; si c'était la page affichée, on passe à la voisine.
  useEffect(() => {
    if (!pageRemoval) return;
    const rm = pageRemoval;
    setPageRemoval(null);
    if (rm.by === user?.uid) return;
    setHistory([]);
    setRedoStack([]);
    const cur = pageRef.current;
    if (cur > rm.page) setPage(cur - 1);
    else if (cur === rm.page) {
      showPage(Math.max(0, Math.min(cur, pageCount - 1)));
      toast.info(t('whiteboard.pageRemovedHere', { page: rm.page + 1 }));
    }
  }, [pageRemoval]); // eslint-disable-line react-hooks/exhaustive-deps
  // Garde-fou : jamais sur une page qui n'existe plus
  useEffect(() => { if (page > pageCount - 1 && !pageRemoval) setPage(pageCount - 1); }, [page, pageCount, pageRemoval]);
  const addPage = async () => {
    if (pageCount >= MAX_PAGES) return;
    try {
      // Transaction : si un autre membre ajoute une page au même moment, chacun obtient la sienne
      const ref = doc(db, "whiteboards", boardId);
      const added = await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const count = Math.max(1, snap.data()?.pageCount || 1);
        if (count >= MAX_PAGES) return null;
        tx.update(ref, { pageCount: count + 1 });
        return count;
      });
      if (added == null) return;
      setPageCount((c) => Math.max(c, added + 1));
      showPage(added);
    } catch (error) {
      saveError(error);
    }
  };
  // Supprimer la page affichée : ses éléments sont effacés, les pages suivantes remontent d'un cran
  // (éléments renumérotés, fonds décalés). Il reste toujours au moins une page.
  const deletePage = async () => {
    if (pageCount <= 1) return;
    const p = page;
    if (!window.confirm(t('whiteboard.deletePageConfirm', { page: p + 1 }))) return;
    try {
      const ops = [];
      strokes.forEach((s) => {
        const sp = s.page || 0;
        if (sp === p) ops.push((b) => b.delete(strokeDoc(s.id)));
        else if (sp > p) ops.push((b) => b.update(strokeDoc(s.id), { page: sp - 1 }));
      });
      for (let i = 0; i < ops.length; i += 450) {
        const batch = writeBatch(db);
        ops.slice(i, i + 450).forEach((op) => op(batch));
        await batch.commit();
      }
      const nextBackgrounds = {};
      Object.entries(backgrounds).forEach(([k, url]) => {
        const n = Number(k);
        if (n < p) nextBackgrounds[n] = url;
        else if (n > p) nextBackgrounds[n - 1] = url;
      });
      // pageRemoval : les autres membres connectés se recalent (même contenu à l'écran)
      const update = {
        pageCount: pageCount - 1, backgrounds: nextBackgrounds,
        pageRemoval: { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, page: p, by: user.uid },
      };
      if (p === 0 && legacyImage) update.image = null;
      await updateDoc(doc(db, "whiteboards", boardId), update);
      // Les numéros de page ont changé : l'historique de la séance ne correspond plus
      setHistory([]);
      setRedoStack([]);
      showPage(Math.min(p, pageCount - 2));
      toast.success(t('whiteboard.pageDeleted', { page: p + 1 }));
    } catch (error) {
      saveError(error);
    }
  };

  // --- Import de fichiers : chaque page d'un PDF, et chaque image (photo d'un exercice, capture…),
  // devient une page du tableau avec le fichier en fond. Plusieurs fichiers d'un coup, dans l'ordre choisi.
  const renderBackground = async (draw) => {
    const width = CANVAS_WIDTH * PDF_RENDER_SCALE;
    const height = CANVAS_HEIGHT * PDF_RENDER_SCALE;
    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    await draw(ctx, width, height);
    const blob = await new Promise((resolve) => out.toBlob(resolve, "image/jpeg", 0.85));
    const fileRef = storageRef(storage, `chat_files/${user.uid}/wb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`);
    await uploadBytes(fileRef, blob, { contentType: "image/jpeg" });
    return getDownloadURL(fileRef);
  };
  // Image décodée par le navigateur (orientation de la photo respectée) ; null si le format n'est pas lisible
  const decodeImage = async (file) => {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      return new Promise((resolve) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
        img.src = url;
      });
    }
  };

  const importFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const isPdf = (file) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const isImage = (file) => file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(file.name);
    const isOffice = (file) => /\.(docx?|pptx?|xlsx?|odt|odp|ods|key|pages)$/i.test(file.name);
    const accepted = [];
    for (const file of files) {
      if (isOffice(file)) { toast.error(t('whiteboard.import.office', { name: file.name })); continue; }
      if (!isPdf(file) && !isImage(file)) { toast.error(t('whiteboard.import.unsupported', { name: file.name })); continue; }
      if (isPdf(file) && file.size > MAX_PDF_SIZE) { toast.error(t('whiteboard.pdf.tooBig')); continue; }
      if (isImage(file) && file.size > MAX_IMAGE_SIZE) { toast.error(t('whiteboard.import.imageTooBig', { name: file.name })); continue; }
      accepted.push(file);
    }
    if (!accepted.length) { if (pdfInputRef.current) pdfInputRef.current.value = ""; return; }
    try {
      setImporting({ done: 0, total: 0 });
      // 1) on prépare chaque page à importer (les PDF sont ouverts pour connaître leur nombre de pages)
      const jobs = [];
      let truncated = false;
      let pdfjs = null;
      for (const file of accepted) {
        if (isPdf(file)) {
          if (!pdfjs) {
            // Version « legacy » : fonctionne aussi sur les navigateurs un peu anciens (Safari < 17.4…)
            const [lib, worker] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.min.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]);
            lib.GlobalWorkerOptions.workerSrc = worker.default;
            pdfjs = lib;
          }
          const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
          const n = Math.min(pdf.numPages, MAX_PDF_PAGES);
          if (pdf.numPages > n) truncated = true;
          for (let i = 1; i <= n; i++) jobs.push({ pdf, page: i });
        } else {
          jobs.push({ image: file });
        }
      }
      // Tableau encore vierge : l'import commence à la page 1, sinon il s'ajoute à la fin
      const isBlank = pageCount === 1 && strokes.length === 0 && !backgrounds[0] && !legacyImage;
      const start = isBlank ? 0 : pageCount;
      const total = Math.min(jobs.length, MAX_PAGES - start);
      if (jobs.length > total) truncated = true;
      setImporting({ done: 0, total });

      // 2) chaque page est rendue en image, envoyée, puis ajoutée au tableau
      const uploaded = [];
      let done = 0;
      for (const job of jobs.slice(0, total)) {
        let url = null;
        if (job.pdf) {
          const pdfPage = await job.pdf.getPage(job.page);
          url = await renderBackground(async (ctx, width, height) => {
            const base = pdfPage.getViewport({ scale: 1 });
            const viewport = pdfPage.getViewport({ scale: Math.min(width / base.width, height / base.height) });
            ctx.translate((width - viewport.width) / 2, (height - viewport.height) / 2);
            await pdfPage.render({ canvasContext: ctx, viewport }).promise;
          });
        } else {
          const img = await decodeImage(job.image);
          if (!img) { toast.error(t('whiteboard.import.unreadable', { name: job.image.name })); continue; }
          url = await renderBackground((ctx, width, height) => {
            const w = img.width, h = img.height;
            const k = Math.min(width / w, height / h);
            ctx.drawImage(img, (width - w * k) / 2, (height - h * k) / 2, w * k, h * k);
            img.close?.();
          });
        }
        uploaded.push(url);
        done++;
        setImporting({ done, total });
      }
      if (!done) return;
      // Les pages sont réservées au moment d'enregistrer (transaction) : si un autre membre a ajouté
      // des pages ou importé un fichier pendant l'envoi, rien n'est écrasé, l'import se place à la suite
      const ref = doc(db, "whiteboards", boardId);
      const placed = await runTransaction(db, async (tx) => {
        const d = (await tx.get(ref)).data() || {};
        const count = Math.max(1, d.pageCount || 1);
        const stillBlank = isBlank && count === 1 && !(d.backgrounds || {})[0] && !strokesRef.current.length;
        const from = stillBlank ? 0 : count;
        const n = Math.min(uploaded.length, MAX_PAGES - from);
        if (n <= 0) return null;
        const update = { pageCount: Math.max(count, from + n) };
        uploaded.slice(0, n).forEach((url, i) => { update[`backgrounds.${from + i}`] = url; });
        tx.update(ref, update);
        return { from, n, count: Math.max(count, from + n) };
      });
      if (!placed) { toast.error(t('whiteboard.pdf.truncated', { count: 0 })); return; }
      setPageCount((c) => Math.max(c, placed.count));
      showPage(placed.from);
      toast.success(t(truncated || placed.n < done ? 'whiteboard.pdf.truncated' : 'whiteboard.pdf.done', { count: placed.n }));
    } catch (error) {
      console.error("Import :", error);
      // Cause précise plutôt qu'un message générique (et le code, pour nous aider à corriger)
      // Réponse du serveur Storage (ex. jeton App Check refusé ou règle) : dit pourquoi l'envoi est refusé
      let server = "";
      try { server = JSON.parse(error?.customData?.serverResponse || "{}")?.error?.message || ""; } catch { server = String(error?.customData?.serverResponse || ""); }
      const code = String(error?.code || error?.name || "");
      const detail = [code, server.slice(0, 140)].filter(Boolean).join(" — ");
      const reason =
        error?.name === "PasswordException" ? 'whiteboard.import.errors.password'
        : error?.name === "InvalidPDFException" || error?.name === "FormatError" ? 'whiteboard.import.errors.invalid'
        : code === "storage/unauthorized" || code === "permission-denied" ? 'whiteboard.import.errors.denied'
        : code === "storage/quota-exceeded" ? 'whiteboard.import.errors.quota'
        : /network|retry-limit|unavailable|canceled/i.test(code) || !navigator.onLine ? 'whiteboard.import.errors.network'
        : error instanceof TypeError ? 'whiteboard.import.errors.browser'
        : null;
      toast.error(reason ? t(reason) : t('whiteboard.import.error'), { description: detail ? t('whiteboard.import.errors.code', { code: detail, interpolation: { escapeValue: false } }) : undefined, duration: 15000 });
    } finally {
      setImporting(null);
      if (pdfInputRef.current) pdfInputRef.current.value = "";
    }
  };

  const handleSaveColor = () => {
    if (color === INK || savedColors.includes(color) || PRESET_COLORS.includes(color)) return;
    const next = [color, ...savedColors].slice(0, 8);
    setSavedColors(next);
    try { localStorage.setItem("buddyetude_saved_colors", JSON.stringify(next)); } catch { /* stockage indisponible */ }
  };

  if (!isValidBoard) return null;

  // Cadre de l'élément sélectionné (en % du tableau, pour suivre le redimensionnement)
  let shownSelected = selected && selected.id !== editingId
    ? (moving && moving.id === selected.id ? translated(selected, moving.dx, moving.dy) : selected) : null;
  if (shownSelected && resizing?.id === shownSelected.id) shownSelected = { ...shownSelected, ...resizing.patch };
  const selBox = shownSelected ? boxOf(shownSelected) : null;
  const pct = (v, total) => `${(v / total) * 100}%`;
  // Zone de saisie : mise en page calculée comme celle du texte final
  const editorStyle = textInput.visible ? (textInput.style || newTextStyle()) : null;
  const editorLayout = editorStyle ? layoutText({ ...editorStyle, text: textInput.text || t('whiteboard.textPlaceholder') }) : null;
  const editorBox = editorStyle ? { x: textInput.x, y: textInput.y, w: editorStyle.w || editorLayout.width + editorStyle.fontSize * 0.6, h: editorLayout.boxHeight } : null;
  // Saisie en 16 px au moins (sinon l'iPhone zoome), ramenée à la bonne taille par la mise à l'échelle
  const editorK = editorStyle ? Math.min(1, editorStyle.fontSize / 16) : 1;
  // Taille et couleur affichées dans la barre : celles du texte (en cours, sélectionné ou prochain), sinon de l'élément sélectionné
  const activeSize = textContext
    ? Number(Object.keys(FONT_SIZES).find((k) => FONT_SIZES[k] === fmt.fontSize))
    : selected ? selected.width : lineWidth;
  const activeColor = textContext ? fmt.color : selected ? (selected.color || INK) : color;
  // La barre de mise en forme passe en bas quand le texte est tout en haut du tableau (pour ne pas le cacher)
  const fmtTargetY = editorBox ? editorBox.y : selected?.tool === "text" ? selected.y : CANVAS_HEIGHT;
  const fmtAtBottom = fmtTargetY < 150;
  const toggleMenu = (name) => setOpenMenu((m) => (m === name ? null : name));
  const boxWidthNow = editorBox ? editorBox.w : selected?.tool === "text" ? layoutText(selected).width : 320;
  const sizeLabel = tool === "eraser" ? 'whiteboard.sizeEraser'
    : (tool === "text" || selected?.tool === "text") ? 'whiteboard.sizeText' : 'whiteboard.size';
  // Les boutons de la barre ne retirent pas le focus de la saisie : changer la couleur ou la taille
  // pendant qu'on écrit s'applique au texte en cours au lieu de le valider avec l'ancienne
  const keepFocus = (e) => e.preventDefault();

  // Portail vers <body> : rendu dans le <main> de Layout (qui crée son propre contexte
  // d'empilement), le tableau passait sous l'en-tête mobile malgré son z-index.
  return createPortal(
    <div className="fixed inset-0 bg-slate-50 dark:bg-ink-950 z-[9999] flex flex-col transition-colors duration-300 overscroll-none"
         style={{ backgroundImage: "radial-gradient(currentColor 1px, transparent 1px)", backgroundSize: "24px 24px" }}>

      {/* EN-TÊTE (sur téléphone, les pages passent sur une deuxième ligne) */}
      <div className="bg-white/80 dark:bg-ink-900/90 backdrop-blur-md border-b border-gray-200 dark:border-ink-700 px-3 sm:px-6 py-2 sm:py-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 shadow-sm select-none"
           style={{ paddingTop: "max(0.5rem, env(safe-area-inset-top, 0px))" }}>
        <div className="flex items-center gap-4">
          <Button variant="ghost" onClick={() => navigate(closeTo)} aria-label={t('whiteboard.closeBoard')} className="hover:bg-gray-100 dark:hover:bg-ink-800 text-gray-700 dark:text-gray-300 rounded-xl px-2 sm:px-4">
            <X className="w-5 h-5 sm:mr-2" /> <span className="hidden sm:inline">{t('whiteboard.closeBoard')}</span>
          </Button>
          <div className="h-6 w-px bg-gray-300 dark:bg-ink-700 hidden md:block"></div>
          <h2 className="font-bold text-gray-800 dark:text-gray-100 hidden md:block truncate max-w-[16rem]">{group?.name || t('whiteboard.title')}</h2>
        </div>

        {/* Pages */}
        <div className="flex items-center gap-1 order-last w-full justify-center sm:order-none sm:w-auto">
          <Button variant="ghost" size="icon" onClick={() => goToPage(page - 1)} disabled={page === 0} aria-label={t('whiteboard.prevPage')} className="rounded-xl h-9 w-9">
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="text-sm font-medium tabular-nums text-gray-700 dark:text-gray-300 min-w-[3.5rem] text-center" aria-live="polite">
            {t('whiteboard.pageOf', { page: page + 1, count: pageCount })}
          </span>
          <Button variant="ghost" size="icon" onClick={() => goToPage(page + 1)} disabled={page >= pageCount - 1} aria-label={t('whiteboard.nextPage')} className="rounded-xl h-9 w-9">
            <ChevronRight className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={addPage} disabled={pageCount >= MAX_PAGES} aria-label={t('whiteboard.addPage')} title={t('whiteboard.addPage')} className="rounded-xl h-9 w-9">
            <Plus className="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" onClick={deletePage} disabled={pageCount <= 1} aria-label={t('whiteboard.deletePage')} title={t('whiteboard.deletePage')} className="rounded-xl h-9 w-9 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 disabled:text-gray-400">
            <FileMinus className="w-4 h-4" />
          </Button>
          {/* Zoom (aussi : pincer à deux doigts, Ctrl + molette) */}
          <span aria-hidden="true" className="w-px h-5 bg-gray-200 dark:bg-ink-700 mx-0.5" />
          <Button variant="ghost" size="icon" onClick={() => zoomBy(1 / 1.25)} disabled={zoom <= ZOOM_MIN} aria-label={t('whiteboard.zoom.out')} title={t('whiteboard.zoom.out')} className="rounded-xl h-9 w-9">
            <ZoomOut className="w-4 h-4" />
          </Button>
          <button type="button" onClick={() => zoomBy(1 / zoom)} disabled={zoom === 1} aria-label={t('whiteboard.zoom.reset')} title={t('whiteboard.zoom.reset')}
            className="text-xs font-semibold tabular-nums text-gray-600 dark:text-gray-300 w-11 h-9 rounded-xl hover:bg-gray-100 dark:hover:bg-ink-800 disabled:hover:bg-transparent">
            {Math.round(zoom * 100)} %
          </button>
          <Button variant="ghost" size="icon" onClick={() => zoomBy(1.25)} disabled={zoom >= ZOOM_MAX} aria-label={t('whiteboard.zoom.in')} title={t('whiteboard.zoom.in')} className="rounded-xl h-9 w-9">
            <ZoomIn className="w-4 h-4" />
          </Button>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <input ref={pdfInputRef} type="file" multiple accept="application/pdf,image/*,.heic,.heif,.doc,.docx,.ppt,.pptx,.odt,.odp" className="hidden" onChange={(e) => importFiles(e.target.files)} />
          <Button onClick={() => pdfInputRef.current?.click()} disabled={Boolean(importing)} variant="outline" aria-label={t('whiteboard.import.button')} title={t('whiteboard.import.button')}
            className="border-gray-200 dark:border-ink-700 text-gray-700 dark:text-gray-300 rounded-xl px-2.5 sm:px-4">
            {importing ? <Loader2 className="w-4 h-4 sm:mr-2 animate-spin" /> : <FileUp className="w-4 h-4 sm:mr-2" />}
            <span className="hidden sm:inline">{importing ? t('whiteboard.pdf.progress', { done: importing.done, total: importing.total || "…" }) : t('whiteboard.import.button')}</span>
          </Button>
          <Button onClick={undo} disabled={!canUndo} variant="outline" aria-label={t('whiteboard.undo')} title={t('whiteboard.undoTitle')}
            className="border-gray-200 dark:border-ink-700 text-gray-700 dark:text-gray-300 rounded-xl disabled:opacity-40 px-2.5 sm:px-4">
            <Undo2 className="w-4 h-4 lg:mr-2" /> <span className="hidden lg:inline">{t('whiteboard.undo')}</span>
          </Button>
          <Button onClick={redo} disabled={!canRedo} variant="outline" aria-label={t('whiteboard.redo')} title={t('whiteboard.redoTitle')}
            className="border-gray-200 dark:border-ink-700 text-gray-700 dark:text-gray-300 rounded-xl disabled:opacity-40 px-2.5 sm:px-4">
            <Redo2 className="w-4 h-4 lg:mr-2" /> <span className="hidden lg:inline">{t('whiteboard.redo')}</span>
          </Button>
          <Button onClick={downloadBoard} variant="outline" aria-label={t('whiteboard.export')} title={t('whiteboard.export')}
            className="border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/10 hover:bg-indigo-100 dark:hover:bg-indigo-500/20 rounded-xl px-2.5 sm:px-4">
            <Download className="w-4 h-4 lg:mr-2" /> <span className="hidden lg:inline">{t('whiteboard.export')}</span>
          </Button>
        </div>
      </div>

      {/* ZONE DE DESSIN : le tableau tient en entier entre l'en-tête et la barre d'outils */}
      <div ref={areaRef} className="flex-1 min-h-0 px-3 pt-3 pb-36 sm:pb-24 md:px-8 md:pt-4 md:pb-24 relative">
        {/* Zone qui défile quand le tableau est zoomé (m-auto : centré tant qu'il tient à l'écran) */}
        <div ref={scrollRef} className={`absolute inset-0 flex px-3 pt-3 pb-36 sm:pb-24 md:px-8 md:pt-4 md:pb-24 ${zoom > 1 ? "overflow-auto overscroll-contain" : "overflow-hidden"}`}>
        <div ref={boardRef} className={`relative m-auto shrink-0 shadow-2xl rounded-xl ring-1 ring-gray-200 dark:ring-ink-700 overflow-hidden ${background ? "bg-white" : "bg-white dark:bg-ink-900"}`}
             style={{ width: fitWidth ? `${fitWidth * zoom}px` : "100%", maxWidth: zoom > 1 ? "none" : `${CANVAS_WIDTH}px` }}>
          {/* Fond de la page (PDF ou photo importés), sous le dessin : la gomme ne l'efface pas */}
          {background && <img src={background} alt="" draggable={false} className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none" />}
          <canvas
            ref={canvasRef}
            width={Math.round(CANVAS_WIDTH * res)}
            height={Math.round(CANVAS_HEIGHT * res)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onLostPointerCapture={onPointerEnd}
            onPointerLeave={hidePreview}
            onDoubleClick={onDoubleClick}
            style={{ width: "100%", aspectRatio: `${CANVAS_WIDTH} / ${CANVAS_HEIGHT}`, touchAction: "none" }}
            className={`relative block ${tool === "text" ? "cursor-text" : tool === "select" ? "cursor-default" : "cursor-none"}`}
          />
          {/* Taille réelle du stylo / de la gomme, sous le curseur */}
          <div ref={previewRef} aria-hidden="true"
            className="absolute left-0 top-0 rounded-full pointer-events-none z-40 hidden"
            style={{
              border: tool === "eraser" ? "1.5px dashed #6b7280" : `2px solid ${resolveColor(color)}`,
              background: tool === "eraser" ? "rgba(255,255,255,.35)" : "transparent",
              boxShadow: "0 0 0 1px rgba(255,255,255,.85), 0 0 0 2px rgba(0,0,0,.25)",
            }} />

          {/* Élément sélectionné : cadre + actions */}
          {selBox && (
            <>
              <div aria-hidden="true" className="absolute pointer-events-none rounded-md border-2 border-dashed border-indigo-500 z-30"
                style={{ left: pct(selBox.x - 6, CANVAS_WIDTH), top: pct(selBox.y - 6, CANVAS_HEIGHT), width: pct(selBox.w + 12, CANVAS_WIDTH), height: pct(selBox.h + 12, CANVAS_HEIGHT) }} />
              {selected.tool === "text" && !moving && resizeHandles({ x: selBox.x - 6, y: selBox.y - 6, w: selBox.w + 12, h: selBox.h + 12 }, "selection")}
              {!moving && !resizing && (
                <div className="absolute z-40 flex gap-1 rounded-xl bg-white dark:bg-ink-900 shadow-lg ring-1 ring-gray-200 dark:ring-ink-700 p-1 select-none"
                  style={{
                    ...(selBox.x + selBox.w / 2 > CANVAS_WIDTH / 2
                      ? { right: pct(Math.max(0, CANVAS_WIDTH - (selBox.x + selBox.w + 6)), CANVAS_WIDTH) }
                      : { left: pct(Math.max(0, selBox.x - 6), CANVAS_WIDTH) }),
                    ...(selBox.y > 70 ? { bottom: pct(CANVAS_HEIGHT - selBox.y + 12, CANVAS_HEIGHT) } : { top: pct(Math.min(selBox.y + selBox.h + 12, CANVAS_HEIGHT - 50), CANVAS_HEIGHT) }),
                  }}>
                  {selected.tool === "text" && (
                    <button type="button" onClick={() => editText(selected)} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-ink-800 touch-manipulation">
                      <PencilLine className="w-3.5 h-3.5" /> {t('whiteboard.selection.edit')}
                    </button>
                  )}
                  <button type="button" onClick={deleteSelected} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 touch-manipulation">
                    <Trash2 className="w-3.5 h-3.5" /> {t('whiteboard.selection.delete')}
                  </button>
                </div>
              )}
            </>
          )}

          {/* Saisie : même police, même mise en forme et même position que le texte une fois validé.
              Taille réelle (≥ 16 px en général : pas de zoom sur iPhone) réduite à l'échelle du tableau.
              Entrée = nouvelle ligne (comme dans un traitement de texte) ; clic à côté, Échap,
              Ctrl+Entrée ou « Terminé » = valider. */}
          {editorStyle && (
            <>
              <textarea
                ref={textInputRef}
                value={textInput.text}
                maxLength={MAX_TEXT}
                rows={1}
                wrap={editorStyle.w ? "soft" : "off"}
                spellCheck
                autoCapitalize="sentences"
                enterKeyHint="enter"
                onChange={(e) => setTextInput((ti) => ({ ...ti, text: e.target.value }))}
                onBlur={() => { if (!skipBlurRef.current) finalizeText(); }}
                onKeyDown={(e) => {
                  if (e.ctrlKey || e.metaKey) {
                    const key = { b: "bold", i: "italic", u: "underline" }[e.key.toLowerCase()];
                    if (key) { e.preventDefault(); toggle(key); return; }
                    if (e.key === "Enter") { e.preventDefault(); finalizeText(); return; }
                  }
                  if (e.key === "Escape") { e.preventDefault(); finalizeText(); }
                }}
                placeholder={t('whiteboard.textPlaceholder')}
                aria-label={t('whiteboard.tools.text')}
                className="placeholder:text-gray-400"
                style={{
                  position: "absolute",
                  left: pct(textInput.x, CANVAS_WIDTH),
                  top: pct(textInput.y, CANVAS_HEIGHT),
                  transform: `scale(${scale * editorK})`,
                  transformOrigin: "0 0",
                  width: `${(editorStyle.w || editorLayout.width + editorStyle.fontSize * 0.6) / editorK}px`,
                  height: `${editorLayout.boxHeight / editorK}px`,
                  font: fontOf({ ...editorStyle, fontSize: editorStyle.fontSize / editorK }),
                  lineHeight: LINE_HEIGHT,
                  textAlign: editorStyle.align,
                  textDecoration: editorStyle.underline ? "underline" : "none",
                  color: editorStyle.highlight && editorStyle.color === INK ? "#09090b" : resolveColor(editorStyle.color),
                  background: editorStyle.highlight || "transparent",
                  border: "none",
                  outline: `${2 / (scale * editorK)}px dashed #6366f1`,
                  outlineOffset: `${4 / (scale * editorK)}px`,
                  borderRadius: 2,
                  padding: 0,
                  margin: 0,
                  resize: "none",
                  overflow: "hidden",
                  whiteSpace: editorStyle.w ? "pre-wrap" : "pre",
                  overflowWrap: editorStyle.w ? "anywhere" : "normal",
                  zIndex: 50,
                }}
              />
              {resizeHandles(editorBox, "edit", 5)}
            </>
          )}
        </div>
        </div>

        {/* BARRE DE MISE EN FORME DU TEXTE : visible pendant la saisie, sur un texte sélectionné, ou
            avec l'outil Texte (elle règle alors le prochain texte). Ses boutons ne retirent pas le
            focus de la saisie. */}
        {textContext && (
          <div role="toolbar" aria-label={t('whiteboard.format.label')}
            onPointerDown={keepFocus} onMouseDown={keepFocus}
            className={`absolute left-1/2 -translate-x-1/2 z-[60] ${fmtAtBottom ? "bottom-40 sm:bottom-24 md:bottom-28" : "top-1"} w-max max-w-[calc(100%-1rem)] bg-white/95 dark:bg-ink-900/95 backdrop-blur-xl shadow-xl border border-gray-200 dark:border-ink-700 rounded-2xl p-1 flex flex-wrap items-center justify-center gap-0.5 select-none touch-manipulation`}>
            <div className="relative">
              <FmtButton wide onClick={() => toggleMenu("font")} label={t('whiteboard.format.font')}>
                <span className="text-sm w-24 sm:w-28 truncate text-left" style={{ fontFamily: FONT_FAMILIES[fmt.fontFamily] }}>{t(`whiteboard.format.fonts.${fmt.fontFamily}`)}</span>
                <ChevronDown className="w-3.5 h-3.5 opacity-60" />
              </FmtButton>
              {openMenu === "font" && (
                <FmtMenu up={fmtAtBottom}>
                  {Object.keys(FONT_FAMILIES).map((f) => (
                    <FmtItem key={f} active={fmt.fontFamily === f} style={{ fontFamily: FONT_FAMILIES[f] }} onClick={() => { applyTextStyle({ fontFamily: f }); setOpenMenu(null); }}>
                      {t(`whiteboard.format.fonts.${f}`)}
                    </FmtItem>
                  ))}
                </FmtMenu>
              )}
            </div>
            <FmtButton onClick={() => applyTextStyle({ fontSize: nextSize(fmt.fontSize, -1) })} label={t('whiteboard.format.smaller')}><AArrowDown className="w-4 h-4" /></FmtButton>
            <div className="relative">
              <FmtButton wide onClick={() => toggleMenu("size")} label={t('whiteboard.format.size')}>
                <span className="text-sm tabular-nums w-6 text-center">{fmt.fontSize}</span>
                <ChevronDown className="w-3.5 h-3.5 opacity-60" />
              </FmtButton>
              {openMenu === "size" && (
                <FmtMenu up={fmtAtBottom}>
                  {TEXT_SIZES.map((size) => (
                    <FmtItem key={size} active={fmt.fontSize === size} onClick={() => { applyTextStyle({ fontSize: size }); setOpenMenu(null); }}>{size}</FmtItem>
                  ))}
                </FmtMenu>
              )}
            </div>
            <FmtButton onClick={() => applyTextStyle({ fontSize: nextSize(fmt.fontSize, 1) })} label={t('whiteboard.format.bigger')}><AArrowUp className="w-4 h-4" /></FmtButton>
            <FmtSep />
            <FmtButton active={fmt.bold === true} onClick={() => toggle("bold")} label={t('whiteboard.format.bold')}><Bold className="w-4 h-4" /></FmtButton>
            <FmtButton active={fmt.italic} onClick={() => toggle("italic")} label={t('whiteboard.format.italic')}><Italic className="w-4 h-4" /></FmtButton>
            <FmtButton active={fmt.underline} onClick={() => toggle("underline")} label={t('whiteboard.format.underline')}><Underline className="w-4 h-4" /></FmtButton>
            <FmtSep />
            {[["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]].map(([a, Icon]) => (
              <FmtButton key={a} active={fmt.align === a} onClick={() => applyTextStyle({ align: a })} label={t(`whiteboard.format.align.${a}`)}><Icon className="w-4 h-4" /></FmtButton>
            ))}
            <FmtSep />
            <div className="relative">
              <FmtButton onClick={() => toggleMenu("color")} label={t('whiteboard.format.color')}>
                <span className="flex flex-col items-center leading-none">
                  <Baseline className="w-4 h-4" />
                  <span className="mt-0.5 w-4 h-1 rounded-full" style={{ backgroundColor: resolveColor(fmt.color), boxShadow: "inset 0 0 0 1px rgba(127,127,127,.4)" }} />
                </span>
              </FmtButton>
              {openMenu === "color" && (
                <FmtMenu up={fmtAtBottom}>
                  <div className="grid grid-cols-5 gap-1.5 p-1.5 w-max">
                    {[...PRESET_COLORS, ...savedColors].map((c) => (
                      <button key={c} type="button" onClick={() => { applyTextStyle({ color: c }); setOpenMenu(null); }}
                        aria-label={t('whiteboard.colorLabel', { color: c === INK ? t('whiteboard.ink') : c })}
                        className={`w-7 h-7 rounded-full border-2 ${fmt.color === c ? "border-indigo-500" : "border-transparent"}`}
                        style={{ backgroundColor: resolveColor(c), boxShadow: "inset 0 0 0 1px rgba(127,127,127,.4)" }} />
                    ))}
                  </div>
                </FmtMenu>
              )}
            </div>
            <div className="relative">
              <FmtButton active={Boolean(fmt.highlight)} onClick={() => toggleMenu("highlight")} label={t('whiteboard.format.highlight')}>
                <span className="flex flex-col items-center leading-none">
                  <Highlighter className="w-4 h-4" />
                  <span className="mt-0.5 w-4 h-1 rounded-full" style={{ backgroundColor: fmt.highlight || "transparent", boxShadow: "inset 0 0 0 1px rgba(127,127,127,.4)" }} />
                </span>
              </FmtButton>
              {openMenu === "highlight" && (
                <FmtMenu up={fmtAtBottom}>
                  <div className="flex items-center gap-1.5 p-1.5 w-max">
                    <button type="button" onClick={() => { applyTextStyle({ highlight: null }); setOpenMenu(null); }} aria-label={t('whiteboard.format.noHighlight')} title={t('whiteboard.format.noHighlight')}
                      className={`w-7 h-7 rounded-full border-2 flex items-center justify-center text-gray-500 ${!fmt.highlight ? "border-indigo-500" : "border-gray-200 dark:border-ink-700"}`}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                    {HIGHLIGHTS.map((c) => (
                      <button key={c} type="button" onClick={() => { applyTextStyle({ highlight: c }); setOpenMenu(null); }} aria-label={t('whiteboard.format.highlightColor', { color: c })}
                        className={`w-7 h-7 rounded-full border-2 ${fmt.highlight === c ? "border-indigo-500" : "border-transparent"}`} style={{ backgroundColor: c }} />
                    ))}
                  </div>
                </FmtMenu>
              )}
            </div>
            <FmtSep />
            <FmtButton active={Boolean(fmt.w)} onClick={() => applyTextStyle({ w: fmt.w ? null : Math.round(Math.max(MIN_BOX, boxWidthNow)) })}
              label={t(fmt.w ? 'whiteboard.format.autoWidth' : 'whiteboard.format.fixedWidth')}>
              <WrapText className="w-4 h-4" />
            </FmtButton>
            {textInput.visible && (
              <>
                <FmtSep />
                {/* Supprimer le texte en cours (sans repasser par l'outil Sélection) */}
                <FmtButton onClick={deleteEditingText} label={t('whiteboard.selection.delete')}>
                  <Trash2 className="w-4 h-4 text-red-600 dark:text-red-400" />
                </FmtButton>
              </>
            )}
            {textInput.visible && (
              <FmtButton wide onClick={finalizeText} label={t('whiteboard.format.done')}>
                <Check className="w-4 h-4 text-indigo-600 dark:text-indigo-300" /><span className="text-sm font-semibold hidden sm:inline">{t('whiteboard.format.done')}</span>
              </FmtButton>
            )}
          </div>
        )}

        {isCustomColorOpen && (
          <div onMouseDown={(e) => { if (e.target.tagName !== "INPUT") keepFocus(e); }}
            className="absolute bottom-24 left-1/2 -translate-x-1/2 bg-white/95 dark:bg-ink-900/95 backdrop-blur-xl p-4 rounded-3xl shadow-2xl border border-gray-100 dark:border-ink-700 z-50 flex flex-col gap-3 animate-in fade-in slide-in-from-bottom-5 duration-300 min-w-[250px]">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">{t('whiteboard.customColor')}</span>
              <button onClick={() => setIsCustomColorOpen(false)} aria-label={t('whiteboard.closePicker')} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="custom-picker">
              <HexColorPicker color={resolveColor(activeColor)} onChange={(c) => { setColor(c); if (tool === "eraser") setTool("pen"); if (textInput.visible) applyTextStyle({ color: c }); }} />
            </div>
            <div className="flex items-center gap-2 mt-1">
              <div className="flex-1 flex items-center gap-2 bg-gray-50 dark:bg-ink-950 border border-gray-200 dark:border-ink-700 p-1.5 rounded-xl">
                <div className="w-6 h-6 rounded-md shadow-inner border border-gray-200 dark:border-ink-700" style={{ backgroundColor: resolveColor(color) }} />
                <input type="text" value={resolveColor(color)} onChange={(e) => setColor(e.target.value)} aria-label={t('whiteboard.customColor')}
                  className="w-full bg-transparent text-base sm:text-sm font-mono uppercase text-gray-800 dark:text-gray-200 focus:outline-none" />
              </div>
              <Button onClick={() => { handleSaveColor(); if (selected) pickColor(color); }} variant="outline" aria-label={t('whiteboard.saveColor')} title={t('whiteboard.saveColor')}
                className="rounded-xl px-3 border-indigo-200 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/10">
                <Plus className="w-4 h-4" />
              </Button>
            </div>
            {savedColors.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-1">
                {savedColors.map((c) => (
                  <button key={c} type="button" onClick={() => pickColor(c)} aria-label={c}
                    className="w-6 h-6 rounded-full border border-gray-200 dark:border-ink-700 hover:scale-110 transition-transform" style={{ backgroundColor: c }} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* BARRE D'OUTILS FLOTTANTE (sur deux lignes sur téléphone : tout reste visible, rien à faire défiler) */}
      <div onMouseDown={keepFocus}
        className="absolute left-1/2 -translate-x-1/2 bg-white/95 dark:bg-ink-900/95 backdrop-blur-xl shadow-2xl border border-gray-200 dark:border-ink-700 p-1.5 md:p-2.5 rounded-2xl flex items-center gap-1.5 sm:gap-3 md:gap-4 w-max max-w-[calc(100vw-1rem)] flex-wrap justify-center select-none touch-manipulation"
        style={{ bottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))" }}>
        <div className="flex items-center gap-0.5 bg-gray-100/50 dark:bg-ink-950/50 p-1 rounded-xl shrink-0">
          {[["select", MousePointer2], ["pen", Pen], ["text", Type], ["eraser", Eraser]].map(([name, Icon]) => (
            <button key={name} onClick={() => { if (textInput.visible) finalizeText(); setTool(name); setIsCustomColorOpen(false); if (name === "pen" || name === "eraser") setSelectedId(null); }}
              aria-label={t(`whiteboard.tools.${name}`)} title={t(`whiteboard.tools.${name}Hint`, { defaultValue: t(`whiteboard.tools.${name}`) })} aria-pressed={tool === name}
              className={`p-2 md:p-2.5 rounded-lg transition-all ${tool === name ? "bg-indigo-600 dark:bg-indigo-500 text-white shadow-md" : "text-gray-500 dark:text-gray-400 hover:bg-white dark:hover:bg-ink-800"}`}>
              <Icon className="w-5 h-5" />
            </button>
          ))}
        </div>

        <div className="w-px h-8 bg-gray-200 dark:bg-ink-700 shrink-0 hidden sm:block"></div>

        <div className={`flex items-center gap-1.5 shrink-0 transition-opacity ${tool === "eraser" ? "opacity-30" : "opacity-100"}`}>
          {PRESET_COLORS.map((c) => (
            <button key={c} aria-label={t('whiteboard.colorLabel', { color: c === INK ? t('whiteboard.ink') : c })} title={c === INK ? t('whiteboard.ink') : c}
              onClick={() => { pickColor(c); setIsCustomColorOpen(false); }}
              className={`w-7 h-7 md:w-8 md:h-8 rounded-full border-2 transition-all shrink-0 ${activeColor === c && !isCustomColorOpen && tool !== "eraser" ? "border-indigo-500 scale-110 shadow-lg" : "border-transparent hover:scale-110 shadow-sm"}`}
              style={{ backgroundColor: resolveColor(c), boxShadow: c === INK ? "inset 0 0 0 1px rgba(127,127,127,.5)" : undefined }} />
          ))}
          <button onClick={() => setIsCustomColorOpen(!isCustomColorOpen)} aria-label={t('whiteboard.customColor')} title={t('whiteboard.customColor')}
            className={`w-7 h-7 md:w-8 md:h-8 rounded-full border-2 transition-all shrink-0 flex items-center justify-center bg-gradient-to-tr from-pink-400 via-purple-400 to-indigo-400 ${isCustomColorOpen ? "border-gray-900 dark:border-white scale-110 shadow-lg" : "border-transparent hover:scale-110 shadow-sm"}`}>
            <Palette className="w-4 h-4 text-white" />
          </button>
        </div>

        <div className="w-px h-8 bg-gray-200 dark:bg-ink-700 shrink-0 hidden md:block"></div>

        {/* Taille : du stylo, de la gomme, du texte ou de l'élément sélectionné */}
        <div className="flex items-center gap-0.5 shrink-0 bg-gray-100/50 dark:bg-ink-950/50 p-1 rounded-xl" role="group" aria-label={t('whiteboard.size')}>
          <span className="hidden md:block px-1.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">{t(sizeLabel)}</span>
          {BRUSH_SIZES.map((size, index) => {
            const isText = textContext;
            return (
              <button key={size} aria-label={t('whiteboard.brushSize', { size: index + 1 })} title={t('whiteboard.brushSize', { size: index + 1 })} aria-pressed={activeSize === size} onClick={() => pickSize(size)}
                className={`w-8 h-8 md:w-10 md:h-10 flex items-center justify-center rounded-lg transition-all ${activeSize === size ? "bg-white dark:bg-ink-800 ring-2 ring-indigo-500 shadow-md" : "hover:bg-white dark:hover:bg-ink-800"}`}>
                {isText
                  ? <span className="font-bold leading-none text-gray-700 dark:text-gray-200" style={{ fontSize: 10 + index * 4 }}>A</span>
                  : <Circle style={{ width: 4 + index * 5, height: 4 + index * 5, color: tool === "eraser" ? "#9ca3af" : resolveColor(activeColor), fill: "currentColor" }} />}
              </button>
            );
          })}
        </div>

        <div className="w-px h-8 bg-gray-200 dark:bg-ink-700 shrink-0 hidden sm:block"></div>

        <button onClick={clearBoard} aria-label={t('whiteboard.tools.clearPage')} title={t('whiteboard.tools.clearPage')} className="p-2 md:p-2.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 rounded-xl shrink-0">
          <Trash2 className="w-5 h-5" />
        </button>
      </div>

      <style>{`
        .custom-picker .react-colorful { width: 100%; height: 160px; border-radius: 12px; }
        .custom-picker .react-colorful__saturation { border-radius: 12px 12px 0 0; border-bottom: none; }
        .custom-picker .react-colorful__hue { height: 16px; border-radius: 0 0 12px 12px; margin-top: -1px; }
        .custom-picker .react-colorful__handle { width: 20px; height: 20px; border: 3px solid #ffffff; box-shadow: 0 2px 6px rgba(0,0,0,0.2); }
      `}</style>
    </div>,
    document.body
  );
}
