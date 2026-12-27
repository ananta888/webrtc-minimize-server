import { describe, expect, it } from "vitest";
import { codecompassRoomLink } from "./codecompass-room-link";

describe("explicit public CodeCompass room links", () => {
  it("accepts only canonical views and public Lean source IDs", () => {
    const base = "https://webrtc.ananta.de/codecompass/";
    for (const hash of ["", "#guide", "#zeta", "#overlay", "#analysis"]) {
      expect(codecompassRoomLink(base + hash)).toBe(base + hash);
    }
    const node = "lean:Lib/General/Algebra/DepthBounds.lean:37::exists_monomial_max_norm_coeff";
    const hash = "#analysis?" + new URLSearchParams({ node });
    expect(codecompassRoomLink(base + "lean-3d.html" + hash)).toBe(base + hash);
    const greek = "lean:Lib/Adelic/Adeles/AdditiveCharBasic.lean:15::isOfFinOrder_ψf";
    expect(codecompassRoomLink(base + "#analysis?" + new URLSearchParams({ node: greek }))).toBe(base + "#analysis?" + new URLSearchParams({ node: greek }));
  });
  it("rejects foreign, credential-bearing and arbitrary links, not just suspicious strings", () => {
    for (const value of [
      "javascript:alert(1)", "https://evil.example/codecompass/", "https://webrtc.ananta.de.evil.example/codecompass/",
      "https://webrtc.ananta.de@evil.example/codecompass/", "https://webrtc.ananta.de/codecompass/?key=secret",
      "https://webrtc.ananta.de/codecompass/#guide?key=secret", "https://webrtc.ananta.de/codecompass/#analysis?node=secret",
      "https://webrtc.ananta.de/codecompass/#analysis?node=file%3Ax.lean&key=secret",
      "https://webrtc.ananta.de/codecompass/#analysis?node=file%3Ax.lean%0Asecret",
      "https://webrtc.ananta.de/codecompass/#analysis?node=file%3A..%2Fx.lean",
      "text https://webrtc.ananta.de/codecompass/", "https://webrtc.ananta.de/codecompass/api/auth/login",
    ]) expect(codecompassRoomLink(value)).toBeNull();
  });
});
