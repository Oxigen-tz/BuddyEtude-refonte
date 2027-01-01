// Documents mal formés : npm run test:unit
// Un champ du mauvais type ne doit ni planter l'affichage, ni remplacer l'identifiant réel.
import assert from "node:assert/strict";
import { readFeedback, readGroup, readGroupMessage, readMessage, readProfile, readReport, readRequest, readSession, readStroke } from "../../src/lib/readDoc.js";
import { computeHelp, computeMatch } from "../../src/lib/matching.js";
import serverMatching from "../../functions/matching.js";

const snap = (data) => ({ id: "vrai", data: () => data });
const bad = { a: 1 };
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; } catch (e) { console.log(`  ÉCHEC ${name} — ${e.message}`); process.exitCode = 1; } };

t("identifiant : celui du document, jamais le champ id", () => {
  for (const read of [readProfile, readRequest, readMessage, readSession, readGroup, readGroupMessage, readReport, readFeedback]) {
    assert.equal(read(snap({ id: "faux" })).id, "vrai", read.name);
  }
  assert.equal(readStroke(snap({ id: "faux", tool: "pen", points: [1, 2] })).id, "vrai");
});
t("textes mal formés retirés", () => {
  assert.equal(readGroupMessage(snap({ senderName: bad })).senderName, undefined);
  assert.equal(readMessage(snap({ text: bad })).text, undefined);
  assert.equal(readReport(snap({ reported_user_name: bad })).reported_user_name, undefined);
  assert.equal(readFeedback(snap({ about_uid: bad })).about_uid, undefined);
  assert.equal(readSession(snap({ duration_minutes: bad })).duration_minutes, 60);
  assert.equal(readGroup(snap({ createdAt: { toMillis: 1 } })).createdAt, undefined);
  assert.deepEqual(readGroup(snap({ member_names: { x: bad, y: "Bob" } })).member_names, { y: "Bob" });
});
t("matières : seules les entrées lisibles restent", () => {
  const p = readProfile(snap({ subjects: [null, 3, bad, { name: bad }, "Maths", { name: "Droit", level: bad }], school: bad, city: 4 }));
  assert.deepEqual(p.subjects, ["Maths", { name: "Droit", level: "" }]);
  assert.equal(p.school, undefined);
  assert.deepEqual(readProfile(snap({ subjects: bad })).subjects, []);
});
t("compatibilité : un profil brut mal formé ne lève pas d'erreur", () => {
  const ok = { subjects: [{ name: "Maths", level: "debutant" }], school: "IUT", city: "Lyon", availability: ["Soir"] };
  const broken = { subjects: [null, { name: bad, level: "avance" }, { name: "Maths", level: "avance" }], school: bad, city: bad, availability: 3 };
  assert.deepEqual(computeMatch(ok, broken).sharedSubjects, ["Maths"]);
  assert.deepEqual(computeHelp(ok, broken), ["Maths"]);
  assert.deepEqual(serverMatching.computeMatch(ok, broken).sharedSubjects, ["Maths"]);
  computeMatch({ ...broken, subjects: 5 }, { subjects: "x" });
});
t("tableau blanc : élément non dessinable ignoré, tailles bornées", () => {
  assert.equal(readStroke(snap({ tool: "text", x: bad, y: 1, text: "a" })), null);
  assert.equal(readStroke(snap({ tool: "pen", points: [1, "2"] })), null);
  const s = readStroke(snap({ tool: "text", x: 1, y: 1, text: "a".repeat(5000), fontSize: 1e9 }));
  assert.equal(s.text.length, 1000);
  assert.equal(s.fontSize, 200);
});
console.log(`\nLecture des documents : ${pass} test(s) réussi(s)`);
