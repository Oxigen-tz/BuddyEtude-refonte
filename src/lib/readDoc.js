// Lecture des documents Firestore écrits par les autres étudiants.
//
// Un document mal formé (texte remplacé par un objet, liste par un nombre…) suffisait à planter la
// page de tous ceux qui l'affichaient. Chaque type de document passe donc par ici : un champ qui
// n'a pas le type attendu est ignoré, et l'identifiant est toujours celui du document (jamais un
// champ « id » écrit dedans).

const isText = (v) => typeof v === "string";
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);
const isDate = (v) => typeof v?.toDate === "function" && typeof v?.toMillis === "function";
const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const texts = (v) => (Array.isArray(v) ? v.filter(isText) : []);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

// Copie de data sans les champs dont le type est faux (un champ absent reste absent)
function keepTyped(data, { text = [], number = [], date = [], list = [] }) {
  const out = { ...data };
  const check = (fields, valid) => fields.forEach((f) => { if (f in out && !valid(out[f])) delete out[f]; });
  check(text, isText);
  check(number, isNumber);
  check(date, isDate);
  list.forEach((f) => { if (f in out) out[f] = texts(out[f]); });
  return out;
}
const fields = (snap) => snap.data({ serverTimestamps: "estimate" }) || {};

// Matières d'un profil : un nom, ou { name, level } (les anciens profils n'ont que le nom)
export const validSubjects = (subjects) => (Array.isArray(subjects) ? subjects : [])
  .filter((s) => (isText(s) ? s.trim() : isText(s?.name) && s.name.trim()))
  .map((s) => (isText(s) ? s : { ...s, level: isText(s.level) ? s.level : "" }));

export const readProfile = (snap) => {
  const p = keepTyped(fields(snap), {
    text: ["display_name", "bio", "city", "school", "school_source", "level", "study_style", "photo_url", "verified_domain"],
    list: ["availability", "goals"],
  });
  delete p.full_name; // ancien champ : nom complet du compte, jamais montré aux autres
  return { ...p, subjects: validSubjects(p.subjects), id: snap.id };
};

export const readRequest = (snap) => ({
  ...keepTyped(fields(snap), {
    text: ["from_uid", "to_uid", "from_name", "to_name", "message", "subject", "kind", "status"],
    date: ["createdAt"],
    list: ["participants"],
  }),
  id: snap.id,
});

export const readMessage = (snap) => ({
  ...keepTyped(fields(snap), {
    text: ["text", "senderUid", "chatId", "fileUrl", "fileName", "fileType"],
    date: ["createdAt"],
    list: ["participants", "unreadBy", "undeliveredBy"],
  }),
  id: snap.id,
});

export const readSession = (snap) => {
  const s = keepTyped(fields(snap), {
    text: ["title", "date", "time", "mode", "location", "meeting_url", "notes", "organizer_uid", "organizer_name", "buddy_uid", "buddy_name", "status"],
    number: ["duration_minutes"],
    date: ["start_at", "createdAt"],
  });
  return { ...s, duration_minutes: s.duration_minutes ?? 60, participants: texts(s.participants), id: snap.id };
};

export const readGroup = (snap) => {
  const g = keepTyped(fields(snap), { text: ["name", "subject", "owner_uid"], date: ["createdAt"] });
  return {
    ...g,
    members: texts(g.members),
    member_names: Object.fromEntries(Object.entries(isMap(g.member_names) ? g.member_names : {}).filter(([, name]) => isText(name))),
    id: snap.id,
  };
};

export const readGroupMessage = (snap) => ({
  ...keepTyped(fields(snap), { text: ["text", "senderUid", "senderName"], date: ["createdAt"] }),
  id: snap.id,
});

export const readReport = (snap) => ({
  ...keepTyped(fields(snap), {
    text: ["reporter_uid", "reported_uid", "reported_user_name", "reason", "details", "status"],
    date: ["createdAt"],
  }),
  id: snap.id,
});

export const readFeedback = (snap) => ({
  ...keepTyped(fields(snap), { text: ["from_uid", "about_uid", "sessionId", "comment"], number: ["rating"], date: ["createdAt"] }),
  id: snap.id,
});

// Élément d'un tableau blanc ; null s'il n'est pas dessinable. Mêmes bornes que firestore.rules :
// un texte géant ou une taille démesurée figeait la page de tous les membres.
export const readStroke = (snap) => {
  const s = keepTyped(fields(snap), {
    text: ["tool", "text", "color", "fontFamily", "align", "highlight", "uid"],
    number: ["x", "y", "w", "h", "fontSize", "width", "page"],
    date: ["createdAt"],
  });
  if (isNumber(s.fontSize)) s.fontSize = clamp(s.fontSize, 8, 200);
  if (isNumber(s.width)) s.width = clamp(s.width, 1, 100);
  if (s.tool === "text") {
    if (!isNumber(s.x) || !isNumber(s.y) || !isText(s.text)) return null;
    s.text = s.text.slice(0, 1000);
  } else if (!Array.isArray(s.points) || s.points.length > 6000 || !s.points.every(isNumber)) return null;
  return { ...s, id: snap.id };
};
