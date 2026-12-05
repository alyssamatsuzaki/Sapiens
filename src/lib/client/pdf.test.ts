import { describe, expect, it } from "vitest";
import { findInStream } from "./pdf";

// The page text as the viewer indexes it: letters and digits only, lower-cased.
const PAGE = "theanglethereforecomesfromadifferentinstrumentthantheperiodandisnotderivedfromtheaccelerometertraceitsuncertaintyis05degrees";

describe("finding a quoted passage in the page text", () => {
  it("matches whatever the spacing, case, hyphenation and punctuation", () => {
    expect(findInStream(PAGE, "The angle therefore comes from a different instru-\nment than the period")).toEqual([0, PAGE.indexOf("andisnot")]);
    expect(findInStream(PAGE, "“its uncertainty is 0.5 degrees.”")).toEqual([PAGE.indexOf("itsuncertainty"), PAGE.length]);
  });

  it("still finds most of a quote that is slightly off", () => {
    const hit = findInStream(PAGE, "The angle therefore comes from a different instrument than the timing and is not derived from the accelerometer trace");
    expect(hit).not.toBeNull();
    expect(hit![0]).toBe(0);
    expect(hit![1]).toBeGreaterThan(40);
  });

  it("returns nothing for words that are not on the page, or too few to be sure", () => {
    expect(findInStream(PAGE, "The pendulum was swung in a vacuum chamber at four kelvin")).toBeNull();
    expect(findInStream(PAGE, "the")).toBeNull();
  });
});
