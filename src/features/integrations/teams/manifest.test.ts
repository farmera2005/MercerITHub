import { inflateSync } from "node:zlib";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ACCENT, colorIcon, encodePng, outlineIcon } from "./icons";
import { BOT_COMMANDS, applicationIdUri, teamsManifest, teamsPackage } from "./manifest";

const input = {
  botAppId: "b0b0b0b0-0000-4000-8000-000000000001",
  signInClientId: "c1c1c1c1-0000-4000-8000-000000000002",
  internetUrl: "https://help.example.com/",
  appName: "Mercer Landmark IT Hub",
  version: "1.0.4",
};

/** Reads a PNG back: its size and RGBA pixels (filter type 0 only, as encodePng writes). */
function readPng(png: Uint8Array) {
  const buf = Buffer.from(png);
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let off = 8;
  const chunks: Array<{ type: string; data: Buffer }> = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    chunks.push({ type, data: buf.subarray(off + 8, off + 8 + len) });
    off += 12 + len;
  }
  expect(chunks.map((c) => c.type)).toEqual(["IHDR", "IDAT", "IEND"]);
  const ihdr = chunks[0]!.data;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  expect([ihdr[8], ihdr[9]]).toEqual([8, 6]);
  const raw = inflateSync(chunks[1]!.data);
  expect(raw.length).toBe((width * 4 + 1) * height);
  const pixel = (x: number, y: number) => [
    ...raw.subarray(y * (width * 4 + 1) + 1 + x * 4, y * (width * 4 + 1) + 5 + x * 4),
  ];
  return { width, height, pixel };
}

describe("the app package's icons", () => {
  it("encodes a PNG that reads back", () => {
    const px = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 1, 2, 3, 4]);
    const png = readPng(encodePng(2, 2, px));
    expect([png.width, png.height]).toEqual([2, 2]);
    expect(png.pixel(1, 0)).toEqual([0, 255, 0, 128]);
    expect(png.pixel(1, 1)).toEqual([1, 2, 3, 4]);
  });

  it("is 192×192 in colour: a white bubble on IT Hub's green", () => {
    const png = readPng(colorIcon());
    expect([png.width, png.height]).toEqual([192, 192]);
    const green = [0x22, 0x5a, 0x31, 255];
    expect(png.pixel(2, 2)).toEqual(green);
    expect(png.pixel(96, 60)).toEqual([255, 255, 255, 255]); // the bubble, above the dots
    expect(png.pixel(96, 84)).toEqual(green); // the middle dot
    expect(ACCENT).toBe("#225A31");
  });

  it("is 32×32 in outline: white on transparent", () => {
    const png = readPng(outlineIcon());
    expect([png.width, png.height]).toEqual([32, 32]);
    expect(png.pixel(0, 0)[3]).toBe(0);
    expect(png.pixel(16, 10)).toEqual([255, 255, 255, 255]);
  });
});

describe("teamsManifest", () => {
  const m = teamsManifest(input);

  it("is the bot and the personal tab at the internet address", () => {
    expect(m.manifestVersion).toBe("1.19");
    expect(m.version).toBe("1.0.4");
    expect(m.id).toBe(input.botAppId);
    expect(m.bots[0]!.botId).toBe(input.botAppId);
    expect(m.bots[0]!.scopes).toEqual(["personal", "team"]);
    expect(m.bots[0]!.commandLists[0]!.commands.map((c) => c.title)).toEqual(BOT_COMMANDS.map((c) => c.title));
    expect(m.staticTabs[0]).toMatchObject({ entityId: "ithub", contentUrl: "https://help.example.com/teams/tab" });
    expect(m.validDomains).toEqual(["help.example.com"]);
    expect(m.developer.websiteUrl).toBe("https://help.example.com/");
    expect(m.webApplicationInfo).toEqual({
      id: input.signInClientId,
      resource: `api://help.example.com/${input.signInClientId}`,
    });
  });

  it("keeps names within Teams' limits", () => {
    const long = teamsManifest({ ...input, appName: "A".repeat(120) });
    expect(long.name.short).toHaveLength(30);
    expect(long.name.full).toHaveLength(100);
    expect(long.developer.name).toHaveLength(32);
    expect(long.name.short.endsWith("…")).toBe(true);
    for (const c of m.bots[0]!.commandLists[0]!.commands) {
      expect(c.title.length).toBeLessThanOrEqual(32);
      expect(c.description.length).toBeLessThanOrEqual(128);
    }
    expect(m.description.short.length).toBeLessThanOrEqual(80);
    expect(m.description.full.length).toBeLessThanOrEqual(4000);
  });

  it("gives Teams single sign-on's Application ID URI", () => {
    expect(applicationIdUri("https://help.example.com:8443/x", "abc")).toBe("api://help.example.com:8443/abc");
  });
});

describe("teamsPackage", () => {
  it("zips the manifest and both icons", () => {
    const files = unzipSync(teamsPackage(input));
    expect(Object.keys(files).sort()).toEqual(["color.png", "manifest.json", "outline.png"]);
    expect(JSON.parse(strFromU8(files["manifest.json"]!))).toEqual(teamsManifest(input));
    expect(readPng(files["color.png"]!).width).toBe(192);
    expect(readPng(files["outline.png"]!).width).toBe(32);
  });
});
