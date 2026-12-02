// Établissement « autre » (hors liste Parcoursup) : à valider par la modération.
export const schoolUnverified = (p) => p?.school_source === "other" && p?.school_checked !== true && !p?.verified_domain;
