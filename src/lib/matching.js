// Compatibilité entre deux profils, pour trier la recherche (les plus pertinents d'abord).
// Pondération : une matière en commun compte le plus, puis la même école, le niveau et la ville.
// Recopié dans functions/matching.js (résumé hebdomadaire) : modifier les deux ensemble.

// Toujours un texte, même si la matière est mal formée (null, nombre, objet…)
const subjectName = (s) => { const name = typeof s === "string" ? s : s?.name; return typeof name === "string" ? name : ""; };
const list = (v) => (Array.isArray(v) ? v : []);
const norm = (s) => (typeof s === "string" ? s : "").trim().toLowerCase();

export function computeMatch(me, other) {
  const empty = { score: 0, sharedSubjects: [], sameLevel: false, sameCity: false, sameSchool: false, sharedSlots: [] };
  if (!me || !other) return empty;

  const mine = new Set(list(me.subjects).map((s) => norm(subjectName(s))));
  const sharedSubjects = list(other.subjects)
    .map(subjectName)
    .filter((name) => name && mine.has(norm(name)));

  const sameLevel = Boolean(me.level && me.level === other.level);
  const sameSchool = Boolean(norm(me.school) && norm(me.school) === norm(other.school));
  const sameCity = Boolean(norm(me.city) && norm(me.city) === norm(other.city));
  const sharedSlots = list(other.availability).filter((slot) => list(me.availability).includes(slot));
  const compatibleMode = Boolean((me.is_online && other.is_online) || (me.is_in_person && other.is_in_person && sameCity));

  const score = sharedSubjects.length * 3
    + (sameSchool ? 3 : 0)
    + (sameLevel ? 2 : 0)
    + (sameCity ? 2 : 0)
    + sharedSlots.length
    + (compatibleMode ? 1 : 0);

  return { score, sharedSubjects, sameLevel, sameCity, sameSchool, sharedSlots };
}

// Mentorat : matières où `other` est « Avancé » (et accepte d'aider) alors que `me` y est
// « Débutant » ou « Intermédiaire ». Si `subjectFilter` est donné, seulement cette matière.
export function computeHelp(me, other, subjectFilter = "") {
  if (!me || !other || other.mentor_available === false) return [];
  const needs = new Set(list(me.subjects)
    .filter((s) => s && (s.level === "debutant" || s.level === "intermediaire"))
    .map((s) => norm(subjectName(s))));
  const filter = norm(subjectFilter || "");
  return list(other.subjects)
    .filter((s) => s && s.level === "avance")
    .map(subjectName)
    .filter((name) => name && (filter ? norm(name).includes(filter) : needs.has(norm(name))));
}
