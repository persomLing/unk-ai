// Resource ceiling, not a token-saving target. All supplied evidence below
// this boundary can reach the model; its configured context budget is checked
// separately by the answer loop. Providers may impose smaller limits.
export const PUBLIC_RESEARCH_TEXT_CHARS = 128 * 1024;
// Raw public HTML includes tags and UTF-8 text; allow enough bytes to extract
// the text ceiling in non-Latin languages, while bounding network reads.
export const PUBLIC_RESEARCH_RESPONSE_BYTES = 1024 * 1024;
