import React, { useRef, useState, useEffect, useCallback, useMemo } from "react";
import { createPortal, flushSync } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { db, storage } from "../firebase/config";
import { ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage";
import {
  doc, getDoc, setDoc, onSnapshot, collection, query, orderBy, deleteDoc,
  serverTimestamp, writeBatch, updateDoc,
} from "firebase/firestore";
import { Button } from "@/components/ui/button";
import { HexColorPicker } from "react-colorful";
import { toast } from "sonner";
import {
  X, Eraser, Pen, Trash2, Download, Circle, Palette, Plus, Undo2, Redo2, Type, ChevronLeft, ChevronRight,
  FileUp, FileMinus, Loader2, MousePointer2, PencilLine,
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
const DRAG_THRESHOLD = 4;    // en dessous, c'est un clic et non un glisser
const MAX_PAGES = 200;       // voir firestore.rules
const MAX_PDF_PAGES = 20;    // pages importées par PDF
const MAX_PDF_SIZE = 30 * 1024 * 1024;
const MAX_IMAGE_SIZE = 25 * 1024 * 1024; // photo de téléphone en pleine résolution
const PDF_RENDER_SCALE = 1.5; // fonds rendus en 1800 × 1200 pour rester nets
const FIELD_DEFAULTS = { fontSize: 24, color: "ink", width: 6 };

// "ink" = l'encre par défaut : noire en thème clair, blanche en thème sombre (l'ancien tableau
// enregistrait du noir pur, invisible sur fond sombre)
const INK = "ink";
const PRESET_COLORS = [INK, "#ef4444", "#3b82f6", "#22c55e", "#a855f7"];

// --- Géométrie des éléments (en coordonnées du tableau, 1200 × 800)
let measureCtx = null;
const measure = () => (measureCtx ||= document.createElement("canvas").getContext("2d"));
const fontOf = (size) => `600 ${size}px Inter, sans-serif`;
const textWidth = (text, size) => {
  const ctx = measure();
  ctx.font = fontOf(size);
  return Math.max(...String(text || "").split("\n").map((line) => ctx.measureText(line).width), 0);
};
function boxOf(s) {
  if (s.tool === "text") {
    const size = s.fontSize || 24;
    const lines = String(s.text || "").split("\n").length;
    return { x: s.x, y: s.y, w: Math.max(textWidth(s.text, size), size / 2), h: lines * size * LINE_HEIGHT };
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
      (snap) => setGroup(snap.exists() && (snap.data().members || []).includes(user.uid) ? { id: snap.id, ...snap.data() } : null),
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
  const [textInput, setTextInput] = useState({ visible: false, x: 0, y: 0, text: "", editId: null });
  const textInputRef = useRef(null);
  const isFinalizingRef = useRef(false);
  const skipBlurRef = useRef(false);
  const [selectedId, setSelectedId] = useState(null);

  const [strokes, setStrokes] = useState([]);
  // Mes actions de la séance (sur cet appareil), pour Défaire / Refaire :
  // { page, kind: "add" | "update" | "delete", id, data?, before?, after? }
  const [history, setHistory] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  useEffect(() => { setHistory([]); setRedoStack([]); setSelectedId(null); }, [boardId]);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [backgrounds, setBackgrounds] = useState({});      // { numéro de page: URL de l'image }
  const [importing, setImporting] = useState(null);        // { done, total } pendant un import
  const pdfInputRef = useRef(null);
  const [legacyImage, setLegacyImage] = useState(null);   // ancien format (image entière)
  const drawingRef = useRef(null);                         // trait en cours : { tool, color, width, points }
  const pointerRef = useRef(null);                         // doigt / stylet / souris en cours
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
  const scale = (fitWidth || CANVAS_WIDTH) / CANVAS_WIDTH;

  // --- Lecture : document du tableau (création au premier passage) + éléments en temps réel
  useEffect(() => {
    if (!isValidBoard) return;
    const boardRef = doc(db, "whiteboards", boardId);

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
      setBackgrounds(data.backgrounds || {});
      const image = data.image || null;
      if (!image) { setLegacyImage(null); return; }
      const img = new Image();
      img.onload = () => setLegacyImage(img);
      img.src = image;
    }, () => {});

    const unsubStrokes = onSnapshot(
      query(collection(db, "whiteboards", boardId, "strokes"), orderBy("createdAt")),
      (snap) => setStrokes(snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))),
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
      const size = s.fontSize || 24;
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = resolveColor(s.color);
      ctx.font = fontOf(size);
      ctx.textBaseline = "top";
      String(s.text || "").split("\n").forEach((line, i) => ctx.fillText(line, s.x, s.y + i * size * LINE_HEIGHT));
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
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (legacyImage && page === 0) ctx.drawImage(legacyImage, 0, 0);
    pageStrokes.forEach((s) => {
      if (s.id === editingId) return; // le texte en cours de modification est affiché dans la zone de saisie
      drawStroke(ctx, moving && s.id === moving.id ? translated(s, moving.dx, moving.dy) : s);
    });
    // Le trait en cours est redessiné par-dessus : un trait du binôme reçu pendant qu'on dessine
    // ne l'efface plus
    if (drawingRef.current) drawStroke(ctx, drawingRef.current);
  }, [pageStrokes, legacyImage, page, drawStroke, moving, editingId]);

  useEffect(() => { redraw(); }, [redraw]);

  const getPoint = (e) => {
    const canvas = canvasRef.current;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - rect.left) * (canvas.width / rect.width)),
      y: Math.round((e.clientY - rect.top) * (canvas.height / rect.height)),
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

  const createStroke = (stroke) => {
    const ref = doc(collection(db, "whiteboards", boardId, "strokes"));
    record({ page, kind: "add", id: ref.id });
    setDoc(ref, { ...stroke, page, uid: user.uid, createdAt: serverTimestamp() }).catch(saveError);
  };
  const updateStroke = (s, after) => {
    const before = {};
    Object.keys(after).forEach((k) => { before[k] = s[k] ?? FIELD_DEFAULTS[k]; });
    record({ page: s.page || 0, kind: "update", id: s.id, before, after });
    updateDoc(strokeDoc(s.id), after).catch(saveError);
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
        await updateDoc(strokeDoc(entry.id), entry.before);
        setRedoStack((stack) => [...stack, entry]);
      } else {
        await restore(entry.id, entry.data);
        setRedoStack((stack) => [...stack, entry]);
      }
    } catch (error) {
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
      else if (entry.kind === "update") await updateDoc(strokeDoc(entry.id), entry.after);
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
    setColor(s.color || INK);
    const sizeKey = Object.keys(FONT_SIZES).find((k) => FONT_SIZES[k] === (s.fontSize || 24));
    if (sizeKey) setLineWidth(Number(sizeKey));
    openTextEditor({ x: s.x, y: s.y, text: s.text || "", editId: s.id });
  };
  const closeTextInput = () => {
    skipBlurRef.current = true;
    setTextInput({ visible: false, x: 0, y: 0, text: "", editId: null });
  };

  const finalizeText = () => {
    if (!textInput.visible || isFinalizingRef.current) return;
    isFinalizingRef.current = true;
    try {
      const text = textInput.text.replace(/\s+$/, "").replace(/^\n+/, "").slice(0, MAX_TEXT);
      const fontSize = FONT_SIZES[lineWidth] || 24;
      if (textInput.editId) {
        const original = strokes.find((s) => s.id === textInput.editId);
        if (original) {
          if (!text.trim()) removeStroke(original);   // texte vidé : il est supprimé
          else {
            const after = {};
            if (text !== original.text) after.text = text;
            if (color !== (original.color || INK)) after.color = color;
            if (fontSize !== (original.fontSize || 24)) after.fontSize = fontSize;
            if (Object.keys(after).length) updateStroke(original, after);
          }
        }
      } else if (text.trim()) {
        createStroke({ tool: "text", color, text, x: textInput.x, y: textInput.y, fontSize });
      }
    } finally {
      closeTextInput();
      isFinalizingRef.current = false;
    }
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
      openTextEditor({ x: g.x, y: g.y, text: "", editId: null });
    }
  };

  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Un deuxième doigt (paume) n'interrompt pas le geste en cours. Même pointeur : son
    // relâchement a été perdu, on termine proprement le geste précédent.
    if (pointerRef.current != null && pointerRef.current !== e.pointerId) return;
    if (pointerRef.current === e.pointerId) endGesture();
    pointerRef.current = e.pointerId;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
    setIsCustomColorOpen(false);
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
    if (e.pointerId !== pointerRef.current) return;
    pointerRef.current = null;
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

  const pickColor = (c) => {
    setColor(c);
    if (tool === "eraser") setTool("pen");
    if (selected && !textInput.visible && c !== (selected.color || INK)) updateStroke(selected, { color: c });
  };
  const pickSize = (size) => {
    setLineWidth(size);
    if (!selected || textInput.visible) return;
    if (selected.tool === "text" && FONT_SIZES[size] !== (selected.fontSize || 24)) updateStroke(selected, { fontSize: FONT_SIZES[size] });
    else if (selected.tool !== "text" && size !== selected.width) updateStroke(selected, { width: size });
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
      if (e.key === "Escape") { setSelectedId(null); return; }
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
  const addPage = async () => {
    if (pageCount >= MAX_PAGES) return;
    try {
      await updateDoc(doc(db, "whiteboards", boardId), { pageCount: pageCount + 1 });
      showPage(pageCount);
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
      const update = { pageCount: pageCount - 1, backgrounds: nextBackgrounds };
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
            const [lib, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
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
      const urls = {};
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
        urls[start + done] = url;
        done++;
        setImporting({ done, total });
      }
      if (!done) return;
      await setDoc(doc(db, "whiteboards", boardId), {
        pageCount: Math.max(pageCount, start + done),
        backgrounds: urls,
      }, { merge: true });
      showPage(start);
      toast.success(t(truncated ? 'whiteboard.pdf.truncated' : 'whiteboard.pdf.done', { count: done }));
    } catch (error) {
      console.error("Import :", error);
      toast.error(t('whiteboard.import.error'));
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
  const shownSelected = selected && selected.id !== editingId
    ? (moving && moving.id === selected.id ? translated(selected, moving.dx, moving.dy) : selected) : null;
  const selBox = shownSelected ? boxOf(shownSelected) : null;
  const pct = (v, total) => `${(v / total) * 100}%`;
  const fontSize = FONT_SIZES[lineWidth] || 24;
  const inputWidth = Math.max(textWidth(textInput.text || t('whiteboard.textPlaceholder'), fontSize), fontSize * 4) + fontSize;
  const inputLines = Math.max(1, textInput.text.split("\n").length);
  // Taille affichée dans la barre : celle de l'élément sélectionné s'il y en a un
  const activeSize = selected && !textInput.visible
    ? (selected.tool === "text" ? Number(Object.keys(FONT_SIZES).find((k) => FONT_SIZES[k] === (selected.fontSize || 24))) : selected.width)
    : lineWidth;
  const activeColor = selected && !textInput.visible ? (selected.color || INK) : color;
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
      <div ref={areaRef} className="flex-1 min-h-0 flex justify-center items-center px-3 pt-3 pb-36 sm:pb-24 md:px-8 md:pt-6 md:pb-28 relative">
        <div className={`relative shrink-0 shadow-2xl rounded-xl ring-1 ring-gray-200 dark:ring-ink-700 overflow-hidden ${background ? "bg-white" : "bg-white dark:bg-ink-900"}`}
             style={{ width: fitWidth ? `${fitWidth}px` : "100%", maxWidth: `${CANVAS_WIDTH}px` }}>
          {/* Fond de la page (PDF ou photo importés), sous le dessin : la gomme ne l'efface pas */}
          {background && <img src={background} alt="" draggable={false} className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none" />}
          <canvas
            ref={canvasRef}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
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
              {!moving && (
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

          {/* Saisie : même police, même taille et même position que le texte une fois validé.
              Taille réelle (≥ 16 px, pas de zoom sur iPhone) réduite à l'échelle du tableau. */}
          {textInput.visible && (
            <textarea
              ref={textInputRef}
              value={textInput.text}
              maxLength={MAX_TEXT}
              rows={inputLines}
              wrap="off"
              spellCheck
              enterKeyHint="done"
              onChange={(e) => setTextInput((ti) => ({ ...ti, text: e.target.value }))}
              onBlur={() => { if (!skipBlurRef.current) finalizeText(); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finalizeText(); }
                else if (e.key === "Escape") { e.preventDefault(); closeTextInput(); }
              }}
              placeholder={t('whiteboard.textPlaceholder')}
              aria-label={t('whiteboard.tools.text')}
              className="placeholder:text-gray-400"
              style={{
                position: "absolute",
                left: pct(textInput.x, CANVAS_WIDTH),
                top: pct(textInput.y, CANVAS_HEIGHT),
                transform: `scale(${scale})`,
                transformOrigin: "0 0",
                width: `${inputWidth}px`,
                height: `${inputLines * fontSize * LINE_HEIGHT}px`,
                font: fontOf(fontSize),
                lineHeight: LINE_HEIGHT,
                color: resolveColor(color),
                background: "transparent",
                border: "none",
                outline: `${Math.max(1.5, 2 / scale)}px dashed #6366f1`,
                outlineOffset: `${Math.max(3, 5 / scale)}px`,
                borderRadius: 2,
                padding: 0,
                margin: 0,
                resize: "none",
                overflow: "hidden",
                whiteSpace: "pre",
                zIndex: 50,
              }}
            />
          )}
        </div>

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
              <HexColorPicker color={resolveColor(activeColor)} onChange={(c) => { setColor(c); if (tool === "eraser") setTool("pen"); }} />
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
            const isText = tool === "text" || (selected?.tool === "text" && !textInput.visible && tool === "select");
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
