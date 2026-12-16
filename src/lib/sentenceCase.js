import { useRef } from "react";

// Majuscule en début de phrase, mise par le site lui-même : beaucoup de claviers
// (Android, ordinateur) ignorent autoCapitalize. On ne touche qu'aux lettres que
// l'utilisateur vient de taper ; s'il efface la majuscule ajoutée et retape une
// minuscule, on la lui laisse.

const LOWER = /\p{Ll}/u;

// Une position est un début de phrase si, avant elle, il n'y a que des espaces,
// ou une fin de phrase (. ! ? …) suivie d'au moins un espace / retour à la ligne.
export function isSentenceStart(text, index) {
  let i = index - 1;
  if (i < 0) return true;
  if (text[i] === "\n") return true;
  if (!/\s/.test(text[i])) return false;
  while (i >= 0 && /\s/.test(text[i])) {
    if (text[i] === "\n") return true;
    i--;
  }
  return i < 0 || /[.!?…]/.test(text[i]);
}

// Zone insérée entre prev et next (préfixe et suffixe communs retirés).
function insertedRange(prev, next) {
  let start = 0;
  const max = Math.min(prev.length, next.length);
  while (start < max && prev[start] === next[start]) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--;
    endNext--;
  }
  return { start, end: endNext, removed: prev.slice(start, endPrev) };
}

export function capitalizeTyped(prev, next, skipIndex = -1) {
  if (next.length <= prev.length) return next;
  const { start, end, removed } = insertedRange(prev, next);
  if (removed.length) return next; // remplacement (correcteur, collage par-dessus) : on n'y touche pas
  let out = next;
  for (let i = start; i < end; i++) {
    if (i !== skipIndex && LOWER.test(out[i]) && isSentenceStart(out, i)) {
      out = out.slice(0, i) + out[i].toUpperCase() + out.slice(i + 1);
    }
  }
  return out;
}

/**
 * const caps = useSentenceCase(value, setValue);
 * <input value={value} {...caps} />
 */
export function useSentenceCase(value, setValue) {
  const composing = useRef(false);
  const beforeCompose = useRef("");
  const skip = useRef(-1); // position où l'utilisateur a refusé la majuscule

  const apply = (input, prev, next) => {
    // Majuscule ajoutée puis effacée : on ne la remet pas à cet endroit.
    if (next.length < prev.length) {
      const { start, removed } = insertedRange(prev, next);
      if (removed.length === 1 && /\p{Lu}/u.test(removed) && isSentenceStart(prev, start)) skip.current = start;
      else if (next.length === 0) skip.current = -1;
      return next;
    }
    const out = capitalizeTyped(prev, next, skip.current);
    if (skip.current >= 0 && next.length > prev.length) {
      const { start } = insertedRange(prev, next);
      if (start <= skip.current) skip.current = -1;
    }
    if (out !== next && input) {
      // Même longueur : on garde le curseur où il est.
      const a = input.selectionStart;
      const b = input.selectionEnd;
      input.value = out;
      try { input.setSelectionRange(a, b); } catch { /* champ sans sélection */ }
    }
    return out;
  };

  return {
    onChange: (e) => {
      const next = e.target.value;
      // Pendant la saisie d'un mot (clavier Android, accents…), le clavier garde
      // la main : on corrige à la fin du mot.
      if (composing.current || e.nativeEvent?.isComposing) {
        setValue(next);
        return;
      }
      setValue(apply(e.target, value, next));
    },
    onCompositionStart: () => {
      composing.current = true;
      beforeCompose.current = value;
    },
    onCompositionEnd: (e) => {
      composing.current = false;
      const input = e.target;
      setValue(apply(input, beforeCompose.current, input.value));
    },
  };
}
