import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient } from "matrix-js-sdk";
import { afterEach, expect, it, vi } from "vitest";
import { Sidebar } from "../../src/renderer/components/Sidebar";
import { MessagesButton } from "../../src/renderer/components/DirectInbox";
import * as direct from "../../src/renderer/matrix/directMessages";

afterEach(() => vi.restoreAllMocks());

it("reserves the first rail position outside the draggable server list", () => {
  const html = renderToStaticMarkup(createElement(Sidebar, {
    activeServerId: "b",
    servers: ["a", "b"].map(id => ({ entry: { id, label: id, serverUrl: `https://${id}.test` } })),
  } as unknown as ComponentProps<typeof Sidebar>));
  expect(html).toContain('aria-label="Servers"');
  expect(html).toMatch(/hf-messages-slot.*draggable="true".*a\.test.*aria-current="page".*b\.test.*Add server/);
});

it("labels the active inbox and counts unread messages and requests, excluding muted and blocked peers", () => {
  const client = createClient({ baseUrl: "https://a.test", userId: "@pilot:a.test" });
  const other = createClient({ baseUrl: "https://b.test", userId: "@pilot:b.test" });
  const threads = [
    { state: "ready", unread: 3 }, { state: "request", unread: 0 },
    { state: "request", muted: true }, { state: "ready", unread: 9, blocked: true },
  ] as direct.DirectThread[];
  vi.spyOn(direct, "conversations").mockImplementation(current => current === client ? threads : []);
  const button = (active: typeof client, disabled = false) => renderToStaticMarkup(
    createElement(MessagesButton, { client: active, open: vi.fn(), disabled }),
  );
  const html = button(client);
  expect(html).toContain('aria-label="Messages"');
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('aria-description="a.test · 4 unread messages or requests"');
  expect(html).toContain('class="dm-badge"');
  expect(html).toContain('>4</span>');
  expect(button(other)).not.toContain("dm-badge");
  expect(button(client, true)).toContain('disabled=""');
  threads[0].olderUnread = true;
  expect(button(client)).toContain('>4+</span>');
  threads[0].unread = 99;
  expect(button(client)).toContain('>99+</span>');
});
