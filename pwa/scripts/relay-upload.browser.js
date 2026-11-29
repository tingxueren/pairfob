/** Run on the QA Vite server with phone/tablet touch and desktop mouse/keyboard. */
(async function checkRelayUpload(page, { touch = false, name = "phone", output } = {}) {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const press = async (locator) => touch ? locator.tap() : locator.click();
  await page.goto(new URL("/qa/index.html?scene=guided-attachments-relay&lang=en", page.url()).href);
  await page.waitForFunction(() => window.qa);
  await page.evaluate(() => window.qa.ready);
  const ready = page.locator(".attach-chip.is-ready");
  await page.waitForFunction(() => document.querySelectorAll(".attach-chip.is-ready").length === 2);
  assert(await page.getByText("Uploads need a direct connection", { exact: true }).count() === 0, "obsolete P2P gate");
  const pick = page.getByRole("button", { name: "Add attachments", exact: true });
  const files = [
    { name: "relay-image.png", mimeType: "image/png", buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") },
    { name: "relay-notes.txt", mimeType: "text/plain", buffer: Buffer.from("relay file upload\n") },
  ];
  let chooser = page.waitForEvent("filechooser");
  if (touch) await press(pick);
  else { await pick.focus(); await page.keyboard.press("Enter"); }
  await (await chooser).setFiles(files);
  await page.waitForFunction(() => document.querySelectorAll(".attach-chip.is-ready").length === 4);
  assert(await ready.count() === 4, "image and ordinary file must finish on relay");

  // A verifying connection retains the pick without beginning an upload.
  await page.evaluate(() => window.qa.setConnectionPhase("verifying"));
  chooser = page.waitForEvent("filechooser");
  await press(pick);
  await (await chooser).setFiles({ name: "after-recovery.txt", mimeType: "text/plain", buffer: Buffer.from("recover\n") });
  await page.getByRole("button", { name: /after-recovery.txt.*waiting for the connection/ }).waitFor();
  let calls = await page.evaluate(() => window.qa.calls);
  assert(!calls.some(call => call.method === "attachmentUpload" && call.args[1] === "after-recovery.txt"), "upload sent during verification");
  await page.evaluate(() => {
    window.qa.setConnectionPhase("connected");
    window.qa.emit({ type: "latency", rttMs: 48, transport: "relay" });
  });
  await page.waitForFunction(() => document.querySelectorAll(".attach-chip.is-ready").length === 5);
  calls = await page.evaluate(() => window.qa.calls);
  for (const file of [...files, { name: "after-recovery.txt" }]) {
    assert(calls.filter(call => call.method === "attachmentUpload" && call.args[1] === file.name).length === 1,
      `${file.name} must upload exactly once`);
  }
  assert(!calls.some(call => call.method === "switchTransport"), "uploads changed the network preference");
  await press(page.getByRole("button", { name: /^relay-notes.txt.*ready/ }));
  await page.getByRole("menuitem", { name: "Put in message", exact: true }).waitFor();
  await press(page.getByRole("menuitem", { name: "Put in message", exact: true }));
  assert(await page.locator(".attach-tray").innerText().then(text => !text.includes("direct connection")), "P2P-only copy remains");
  const snapshot = await page.evaluate(() => window.qa.snapshot());
  assert(snapshot.errors.length === 0, JSON.stringify(snapshot.errors));
  assert(snapshot.overflow.documentX === 0, "horizontal page overflow");
  if (output) await page.screenshot({ path: `${output}/relay-upload-${name}.png`, fullPage: true });
  return { profile: name, ready: 5, uploads: calls.filter(call => call.method === "attachmentUpload").length, errors: snapshot.errors };
})
