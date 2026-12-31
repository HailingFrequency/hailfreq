import { Children, createElement, isValidElement, useState, type ComponentProps, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Home } from "../../src/renderer/screens/Home";
import { CommunityConsole, CommunityNav } from "../../src/renderer/components/Community";
import { CommunityChat } from "../../src/renderer/components/CommunityChat";
import { LoungeDialog } from "../../src/renderer/components/LoungeDialog";
import * as layout from "../../src/renderer/matrix/layoutApply";
import { CHANNEL_TYPE_EVENT } from "../../src/renderer/matrix/channels";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function find<P>(tree: ReactNode, type: ComponentType<P>): P | undefined {
  for (const node of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode }>(node)) continue;
    if (node.type === type) return node.props as P;
    const child = find(node.props.children, type);
    if (child) return child;
  }
}

it.each(["membership loss", "room switch"])("releases the Room members overlay on %s", (change) => {
  let joined = true;
  vi.stubGlobal("localStorage", { getItem: () => null });
  vi.spyOn(layout, "orderedNodes").mockReturnValue([{
    id: "net", name: "Net", type: "net",
    children: ["a", "b"].map(id => ({ id, name: id, type: "text", children: [] })),
  }]);
  const props = {
    client: {
      getSafeUserId: () => "@member:test", getHomeserverUrl: () => "https://test.invalid",
      getRooms: () => [],
      getRoom: (roomId: string) => ({
        roomId, getJoinedMembers: () => [], getMyMembership: () => joined ? "join" : "leave",
        currentState: { getStateEvents: (key: string) => key === CHANNEL_TYPE_EVENT
          ? { getContent: () => ({ value: "text" }) } : null },
      }),
    },
    serverEntry: { id: "test", label: "Test" }, crewBoardingToasts: [],
  } as unknown as ComponentProps<typeof Home>;

  // Shallow render with React's own state, without starting IPC, Matrix or audio effects.
  function Probe() {
    const [step, advance] = useState(0);
    const tree = Home(props);
    const nav = find(tree, CommunityNav)!;
    const { enabled } = find(tree, CommunityConsole)!;
    const dialog = find(tree, LoungeDialog)?.title === "Room members";
    if (step === 0) nav.select("net", "a");
    if (step === 1) find(tree, CommunityChat)!.members();
    if (step === 2) {
      expect({ dialog, enabled }).toEqual({ dialog: true, enabled: false });
      if (change === "membership loss") joined = false;
      else nav.select("net", "b");
    }
    if (step === 3) {
      expect(nav.selected).toBe(joined ? "b" : null);
      expect(dialog).toBe(false);
    }
    if (step === 4) {
      expect({ dialog, enabled }).toEqual({ dialog: false, enabled: true });
      joined = true;
      nav.select("net", "a");
    }
    if (step === 5) {
      expect(nav.selected).toBe("a");
      expect(dialog).toBe(false);
    } else advance(step + 1);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
});
