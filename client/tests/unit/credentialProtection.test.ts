import { expect, it, vi } from "vitest";
import { saveCredentials } from "../../src/main/tokens";
const { write, move, remove, backend } = vi.hoisted(() => ({
  write: vi.fn(),
  move: vi.fn(),
  remove: vi.fn(),
  backend: vi.fn(() => "basic_text"),
}));
vi.mock("node:fs/promises", () => ({
  default: { mkdir: vi.fn(), writeFile: write, rename: move, rm: remove },
}));
vi.mock("electron", () => ({
  app: { isPackaged: true, getPath: () => "profile" },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: backend,
    encryptString: () => Buffer.from([1]),
  },
}));
it.runIf(process.platform === "linux")(
  "refuses Linux plaintext fallback in packaged builds",
  async () => {
    await expect(
      saveCredentials(crypto.randomUUID(), {
        userId: "@user:example",
        homeserverUrl: "https://example",
        accessToken: crypto.randomUUID(),
        deviceId: "DEVICE",
      }),
    ).rejects.toThrow(/keyring/i);
    expect(write).not.toHaveBeenCalled();
  },
);
it("does not truncate the current envelope when replacement fails", async () => {
  backend.mockReturnValue("kwallet6");
  move.mockRejectedValueOnce(Error("disk"));
  const id = crypto.randomUUID();
  await expect(
    saveCredentials(id, {
      userId: "@user:example",
      homeserverUrl: "https://example",
      accessToken: crypto.randomUUID(),
      deviceId: "DEVICE",
    }),
  ).rejects.toThrow("disk");
  const [temporary, final] = move.mock.calls[0];
  expect(final.endsWith(id + ".enc")).toBe(true);
  expect(temporary).not.toBe(final);
  expect(write).toHaveBeenCalledWith(
    temporary,
    Buffer.from([1]),
    expect.objectContaining({ mode: 0o600, flag: "wx" }),
  );
  expect(remove).toHaveBeenCalledWith(temporary, { force: true });
});
