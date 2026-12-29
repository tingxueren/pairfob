export type ImageEcho = { reason: string; prompt: string };

export function codexImageEcho(body: string, count: number, before: string, after: string): ImageEcho {
  const reject = (reason: string): ImageEcho => ({ reason, prompt: "" });
  if (count < 1 || body.length > 3000 || /[\r\n\t]|\[Image #|^\s|^\//u.test(body)
    || (body.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 4) return reject("image_body_ineligible");
  const markerCount = (text: string) => text.match(/\[Image #\d+\]/g)?.length ?? 0;
  if (markerCount(after) - markerCount(before) !== count) return reject("image_count_mismatch");
  const line = `› ${body}`;
  if (!/^[ \t]*›(?: |$)/m.test(before) || before.includes(line)) return reject("image_old_prompt");
  const rows = after.split("\n");
  const start = rows.map(row => row.trimStart().startsWith("›")).lastIndexOf(true);
  if (start < 0 || rows[start].trim() !== line || rows[start + 1]?.trim() !== "") return reject("image_body_mismatch");
  for (let index = 1; index <= count; index++) {
    if (rows[start + 1 + index]?.trim() !== `[Image #${index}]`) return reject("image_sequence_mismatch");
  }
  const end = start + 2 + count;
  const footer = rows.slice(end).map(row => row.trim()).filter(Boolean);
  if (footer.length > 1 || (footer.length && !/^(?:gpt-[\w.-]+\b.* · |\? for shortcuts$)/i.test(footer[0]))) {
    return reject("image_extra_rows");
  }
  const prompt = rows.slice(start, end).join("\n").trim();
  return prompt.length <= 4096 ? { reason: "image_candidate", prompt } : reject("image_body_ineligible");
}
