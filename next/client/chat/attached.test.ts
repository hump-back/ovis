import { expect, it } from "bun:test";
import { attachedIn as attached, sentAs } from "./attached.ts";

const attachedIn = (text: string) => { const { words, files } = attached(text, (n) => `Image ${n}`); return { words, files }; };

it("tells the files of a message from its words", () => {
  const one = "/home/sam/My Shop/.ovis/0a1b2c3d-shot.png", two = "C:\\My Shop\\.ovis\\1a1b2c3d-나의_그림.jpg", three = "\\\\till\\srv\\.ovis\\2a1b2c3d-b.txt";
  expect(attachedIn(`Which?\n\nThe left?\n${one}`)).toEqual({ words: "Which?\n\nThe left?", files: [one] });
  expect(attachedIn(`Image 1: ${two}\n${three}\nImage 2: ${one}`)).toEqual({ words: "", files: [two, three, one] });
  // as an agent that takes them in by itself is told them
  expect(attachedIn(`Which?\nImage 1: @"${one}"\nImage 2: @/srv/shop/.ovis/1a1b2c3d-b.png\n@${three}`)).toEqual({ words: "Which?", files: [one, "/srv/shop/.ovis/1a1b2c3d-b.png", three] });
  expect([one, two, three].map(sentAs)).toEqual(["shot.png", "나의_그림.jpg", "b.txt"]);
  // what somebody writes about such a file, or of another one, stays with their words
  for (const words of [
    `Read ${one}`, `${one}\nis gone`, "/review ./.ovis/0a1b2c3d-shot.png", "/review shop/.ovis/0a1b2c3d-shot.png", `/review ${two}`, `/review ${one}`, `/goal make it look like '${one}' but in blue`, `/goal make it look like '${one}'`, `${one} is the old one`, `Image 1: ${one} is better`,
    "Which?\n/var/log/20261104-shop.log", "Image 1: /srv/photos/20261104-beach.jpg", "Image 1: the left one", "/clear", "", `Which?\n@"${two}" or @"${two}"`,
  ]) expect(attachedIn(words)).toEqual({ words, files: [] });
});

it("finds the pictures that today's screens put among the words", () => {
  const one = "/home/sam/My Shop/.ovis/paste-20261225-050324-ca3ed08f.png", two = "C:\\shop\\.ovis\\till_two-20261225-050325-0a3ed08f.jpg", three = "/tmp/shots/paste-20261225-050326-1a3ed08f.webp";
  expect(attachedIn(`@${one} @${two} `)).toEqual({ words: "", files: [one, two] });
  expect(attachedIn(`Make @${one} look like\n@${two}, or @${three} and not @${one}`)).toEqual({ words: `Make Image 1 look like\n@${two}, or Image 2 and not Image 1`, files: [one, three] });
  // no line of them is a file of its own, though the last one is called so
  const last = "/srv/shop/.ovis/0a1b2c3d-x-20261225-050327-2a3ed08f.png";
  expect(attachedIn(`Look\n@/srv/shop/.ovis/shot-20261225-050324-ca3ed08f.png what is that? @${last}`)).toEqual({ words: "Look\nImage 1 what is that? Image 2", files: ["/srv/shop/.ovis/shot-20261225-050324-ca3ed08f.png", last] });
  // a copy has them as they were sent, and where none can be drawn they stay
  expect(attached(`Make @${one} blue`, () => "Image 1").own).toBe(`Make @${one} blue`);
  expect(attached(`Make @${one} blue`, () => null)).toEqual({ words: `Make @${one} blue`, own: `Make @${one} blue`, files: [] });
  expect([one, two, three].map(sentAs)).toEqual(["paste.png", "till_two.jpg", "paste.webp"]);
  expect(sentAs("/shop/.ovis/deadbeef-shot-20261225-050324-ca3ed08f.png")).toBe("shot.png");
  // a file somebody names, one that is no picture, and words between two of them stay as they are
  for (const words of ["Look at @src/shot.png", "@/home/sam/shot.png", `Is ${one} the one?`, `me@${three}`, "@/home/sam/.ovis/notes-20261225-050324-ca3ed08f.txt", "@/etc/hosts and shots/paste-20261225-050324-ca3ed08f.png"]) expect(attachedIn(words)).toEqual({ words, files: [] });
});
