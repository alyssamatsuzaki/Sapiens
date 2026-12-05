// Builds a short SYNTHETIC paper as a PDF, used by the end-to-end test so it needs no
// network and so the scripted answers match the paper. The study and its numbers are
// invented; the PDF says so on every page. To test with a real paper, pass --pdf to e2e.
//
//   node scripts/sample-paper.mjs [out.pdf]

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const W = 612;
const H = 792;
const MARGIN = 64;
const INK = rgb(0.08, 0.09, 0.11);
const SOFT = rgb(0.4, 0.42, 0.47);
const BLUE = rgb(0.16, 0.21, 0.79);
const RED = rgb(0.73, 0.11, 0.11);

export const SAMPLE_TITLE = "Measuring g with a smartphone pendulum: a classroom-scale test of the small-angle approximation";

/** Good answers for the scripted test, written against the text below. */
export const SAMPLE_ANSWERS = {
  opening:
    "They hang a phone as a pendulum bob and use its accelerometer to time the swings. Two things come out: a value of g from the slope of period squared against length, about 9.79 m/s^2 with 0.3% uncertainty, and a check that the period grows with swing amplitude the way the finite-amplitude correction predicts, roughly theta squared over 16, instead of staying constant as the small-angle formula says. Amplitude is read from video, separately from the timing, and timing is calibrated against a GPS clock.",
  figure:
    "The horizontal axis is the release amplitude in degrees, measured from the video, and the vertical axis is the period divided by the small-amplitude period, so it has no units. The points rise along the theory curve to about 1.07 at 60 degrees. If the small-angle approximation held at all amplitudes the points would sit on the flat line at 1.",
};

function wrap(font, text, size, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) > width && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export async function buildSamplePdf() {
  const doc = await PDFDocument.create();
  doc.setTitle(SAMPLE_TITLE);
  doc.setAuthor("Prober test fixture (synthetic)");
  const regular = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const sans = await doc.embedFont(StandardFonts.Helvetica);

  let page;
  let y;
  const newPage = () => {
    page = doc.addPage([W, H]);
    y = H - MARGIN;
    page.drawText("SYNTHETIC SAMPLE PAPER FOR SOFTWARE TESTING. THE STUDY AND ITS DATA ARE INVENTED.", {
      x: MARGIN,
      y: H - 34,
      size: 7.5,
      font: sans,
      color: RED,
    });
    page.drawText(String(doc.getPageCount()), { x: W / 2 - 3, y: 30, size: 9, font: regular, color: SOFT });
  };
  const para = (text, { font = regular, size = 10.5, gap = 8, color = INK, indent = 0 } = {}) => {
    for (const line of wrap(font, text, size, W - 2 * MARGIN - indent)) {
      if (y < MARGIN + 20) newPage();
      page.drawText(line, { x: MARGIN + indent, y, size, font, color });
      y -= size * 1.38;
    }
    y -= gap;
  };
  const heading = (text) => {
    if (y < MARGIN + 60) newPage();
    y -= 4;
    para(text, { font: bold, size: 12.5, gap: 4 });
  };

  /** Axes box with ticks. Returns a function mapping data to page coordinates. */
  const axes = ({ height, xRange, yRange, xTicks, yTicks, xLabel, yLabel, fmtX = String, fmtY = String }) => {
    const left = MARGIN + 70;
    const width = W - 2 * MARGIN - 120;
    const bottom = y - height;
    page.drawRectangle({ x: left, y: bottom, width, height, borderColor: INK, borderWidth: 0.8 });
    const px = (v) => left + ((v - xRange[0]) / (xRange[1] - xRange[0])) * width;
    const py = (v) => bottom + ((v - yRange[0]) / (yRange[1] - yRange[0])) * height;
    for (const t of xTicks) {
      page.drawLine({ start: { x: px(t), y: bottom }, end: { x: px(t), y: bottom - 4 }, thickness: 0.8, color: INK });
      const s = fmtX(t);
      page.drawText(s, { x: px(t) - sans.widthOfTextAtSize(s, 8) / 2, y: bottom - 14, size: 8, font: sans, color: INK });
    }
    for (const t of yTicks) {
      page.drawLine({ start: { x: left, y: py(t) }, end: { x: left - 4, y: py(t) }, thickness: 0.8, color: INK });
      const s = fmtY(t);
      page.drawText(s, { x: left - 8 - sans.widthOfTextAtSize(s, 8), y: py(t) - 3, size: 8, font: sans, color: INK });
    }
    page.drawText(xLabel, { x: left + width / 2 - sans.widthOfTextAtSize(xLabel, 9) / 2, y: bottom - 28, size: 9, font: sans, color: INK });
    page.drawText(yLabel, { x: MARGIN - 2, y: bottom + height + 8, size: 9, font: sans, color: INK });
    y = bottom - 44;
    return { px, py, left, width, bottom };
  };
  const caption = (text) => para(text, { font: italic, size: 9.5, gap: 12 });

  // ----- Page 1 -----
  newPage();
  for (const line of wrap(bold, SAMPLE_TITLE, 17, W - 2 * MARGIN)) {
    page.drawText(line, { x: MARGIN, y, size: 17, font: bold, color: INK });
    y -= 22;
  }
  y -= 2;
  para("A. Example and B. Placeholder, Department of Imaginary Physics (fictional authors)", { font: italic, size: 10 });
  heading("Abstract");
  para(
    "The textbook formula for the period of a pendulum, T0 = 2 pi sqrt(L/g), assumes that the swing is small. We ask whether a single smartphone, used as both the bob and the timer, can measure the gravitational acceleration g to better than 1% and also detect the point where the small-angle approximation fails. Using the phone's accelerometer sampled at 100 Hz we time 50 consecutive swings at five lengths between 0.25 m and 1.25 m and at eight release amplitudes between 5 and 60 degrees. From the slope of T squared against L we obtain g = 9.79 +/- 0.03 m/s^2, in agreement with the local reference value of 9.80 m/s^2. The period rises with amplitude and follows the finite-amplitude prediction T = T0 (1 + theta0^2/16 + 11 theta0^4/3072), reaching 1.073 T0 at 60 degrees, and is inconsistent with a constant period at more than 20 standard deviations. Amplitude is measured from video, independently of the timing data.",
  );
  heading("1. The question");
  para(
    "Classroom pendulum experiments usually report g with an uncertainty of about 2%, limited by hand timing with a stopwatch, and they almost never test the small-angle approximation itself. Students are told that the period does not depend on amplitude, and are rarely shown where that statement stops being true. Two questions follow. First, can an unmodified phone reach an uncertainty well below 1% on g? Second, is the same apparatus precise enough to see the amplitude dependence of the period, which is only 0.5% at 15 degrees?",
  );
  para(
    "The second question is the harder one and it matters more. A measurement of g that agrees with the accepted value does not by itself show that the model is right, because the small-angle formula and the full formula give the same answer at small amplitude. Only the amplitude scan can tell the two models apart.",
  );
  heading("2. Central claim");
  para(
    "We claim that the period of a simple pendulum increases with release amplitude as predicted by the finite-amplitude series, and that a phone-only apparatus resolves this increase while measuring g to 0.3%. The claim would be falsified if the measured period stayed constant within its uncertainty beyond 30 degrees, or if the fitted g differed from the local reference by more than three standard deviations.",
  );

  // ----- Page 2: methods + Figure 1 -----
  newPage();
  heading("3. Methods");
  para(
    "3.1 Apparatus. A 172 g phone in a rigid case hangs from a 0.3 mm steel wire clamped to a door frame. The length L is the distance from the clamp to the centre of mass of the phone, found by balancing the phone on a knife edge. L is measured with a laser distance meter with a resolution of 1 mm. Five lengths are used: 0.250, 0.500, 0.750, 1.000 and 1.250 m.",
  );
  para(
    "3.2 Timing. The phone records acceleration along the wire at 100 Hz. The period is taken from the times of successive maxima of the tension, found by fitting a parabola to the seven samples around each peak, which locates a peak to about 1 ms. Each run times 50 full swings, so the statistical uncertainty of the mean period is below 0.2 ms. The phone clock is calibrated against GPS time over 30 minutes; it runs fast by 18 parts per million, which is corrected.",
  );
  para(
    "3.3 Amplitude. The release angle theta0 is read from a 240 frames-per-second video of the wire against a printed protractor, by a second phone. The angle therefore comes from a different instrument than the period and is not derived from the accelerometer trace. Its uncertainty is 0.5 degrees. Because friction and air drag reduce the amplitude during a run, theta0 for a run is the mean of the first and the fiftieth swing; the amplitude falls by less than 6% over a run.",
  );
  para(
    "3.4 Analysis window. Runs were kept if the phone rotated about the wire by less than 5 degrees, a cut fixed before any period was computed. Of 104 runs, 96 passed. Changing the cut to 3 or 8 degrees moves g by less than 0.01 m/s^2.",
  );
  {
    y -= 6;
    const g = 9.79;
    const a = axes({
      height: 190,
      xRange: [0, 1.4],
      yRange: [0, 6],
      xTicks: [0, 0.25, 0.5, 0.75, 1.0, 1.25],
      yTicks: [0, 1, 2, 3, 4, 5, 6],
      xLabel: "Pendulum length L (m)",
      yLabel: "Period squared T^2 (s^2)",
      fmtX: (v) => v.toFixed(2),
    });
    const slope = (4 * Math.PI ** 2) / g;
    page.drawLine({ start: { x: a.px(0), y: a.py(0) }, end: { x: a.px(1.4), y: a.py(slope * 1.4) }, thickness: 1, color: BLUE });
    [0.25, 0.5, 0.75, 1.0, 1.25].forEach((L, i) => {
      const t2 = slope * L + [0.006, -0.008, 0.004, -0.003, 0.007][i];
      page.drawCircle({ x: a.px(L), y: a.py(t2), size: 3.2, color: INK });
    });
    page.drawText("slope = 4 pi^2 / g = 4.033 s^2/m", { x: a.px(0.1), y: a.py(5.2), size: 9, font: sans, color: BLUE });
    caption(
      "Figure 1. Period squared against pendulum length at 5 degrees amplitude. Horizontal axis: length L in metres, from the laser distance meter. Vertical axis: T^2 in seconds squared, from the accelerometer peak times. Each point is the mean of four runs; error bars are smaller than the symbols. The line is a least-squares fit through the origin with slope 4.033 +/- 0.012 s^2/m.",
    );
  }

  // ----- Page 3: results + Figure 2 -----
  newPage();
  heading("4. Results");
  para(
    "4.1 The value of g. Figure 1 shows T squared against L for the 5 degree runs. The points fall on a straight line through the origin. The slope is 4 pi^2 / g, so g = 4 pi^2 / 4.033 = 9.79 m/s^2. The uncertainty of 0.03 m/s^2 (0.3%) is dominated by the 1 mm uncertainty of the length at the shortest pendulum, not by timing. The local reference value from the national gravity network is 9.80 m/s^2, 0.3 standard deviations away.",
  );
  para(
    "4.2 Amplitude dependence. Figure 2 shows the period at L = 1.000 m for eight release amplitudes, divided by the small-amplitude period T0 = 2.0074 s. If the small-angle approximation were exact, every point would lie on the horizontal dashed line at 1. Instead the ratio rises to 1.073 +/- 0.001 at 60 degrees. The solid curve is the finite-amplitude series with no free parameter. The chi-squared of the data against the curve is 6.9 for 8 points; against the constant line it is 5200.",
  );
  {
    y -= 6;
    const a = axes({
      height: 210,
      xRange: [0, 65],
      yRange: [0.99, 1.09],
      xTicks: [0, 10, 20, 30, 40, 50, 60],
      yTicks: [1.0, 1.02, 1.04, 1.06, 1.08],
      xLabel: "Release amplitude theta0 (degrees, from video)",
      yLabel: "Period ratio T / T0 (dimensionless)",
      fmtY: (v) => v.toFixed(2),
    });
    const ratio = (deg) => {
      const t = (deg * Math.PI) / 180;
      return 1 + t ** 2 / 16 + (11 * t ** 4) / 3072;
    };
    for (let d = 0; d < 65; d += 1) {
      page.drawLine({ start: { x: a.px(d), y: a.py(ratio(d)) }, end: { x: a.px(d + 1), y: a.py(ratio(d + 1)) }, thickness: 1.1, color: BLUE });
    }
    for (let d = 0; d < 65; d += 4) {
      page.drawLine({ start: { x: a.px(d), y: a.py(1) }, end: { x: a.px(d + 2), y: a.py(1) }, thickness: 0.9, color: RED });
    }
    [5, 10, 15, 20, 30, 40, 50, 60].forEach((d, i) => {
      const v = ratio(d) + [0.0004, -0.0006, 0.0005, -0.0003, 0.0007, -0.0008, 0.0004, -0.0002][i];
      page.drawLine({ start: { x: a.px(d), y: a.py(v - 0.001) }, end: { x: a.px(d), y: a.py(v + 0.001) }, thickness: 0.8, color: INK });
      page.drawCircle({ x: a.px(d), y: a.py(v), size: 3, color: INK });
    });
    page.drawText("finite-amplitude theory", { x: a.px(33), y: a.py(1.052), size: 9, font: sans, color: BLUE });
    page.drawText("small-angle approximation (constant)", { x: a.px(22), y: a.py(0.9945), size: 9, font: sans, color: RED });
    caption(
      "Figure 2. Period against release amplitude at L = 1.000 m. Horizontal axis: release amplitude in degrees, read from the video protractor. Vertical axis: measured period divided by the small-amplitude period T0, dimensionless. Points: mean of four runs with one standard deviation error bars. Solid curve: finite-amplitude prediction, no free parameters. Dashed line: the small-angle approximation, which predicts no dependence on amplitude.",
    );
  }

  // ----- Page 4: controls + Figure 3 -----
  newPage();
  heading("5. Controls");
  para(
    "5.1 Air drag and bob mass. Drag could lengthen the period at large amplitude and imitate the effect. We repeated the 40 and 60 degree runs with 200 g of added mass, which halves the relative effect of drag. The period ratio changed by less than 0.0005, well below the 0.073 signal.",
  );
  para(
    "5.2 Wire stretch. At 60 degrees the tension at the bottom of the swing is twice the weight, which stretches the wire. The measured stretch of 0.05 mm changes the period by 0.003%, which is negligible.",
  );
  para(
    "5.3 Timing calibration. The 18 ppm clock correction of section 3.2 was verified with a second phone of a different manufacturer, which gave periods equal within 0.1 ms.",
  );
  para(
    "5.4 Null test. To check that the analysis does not create an amplitude dependence by itself, we shuffled the amplitude labels among the 32 runs at L = 1.000 m 10000 times and refitted the theta0 squared coefficient each time. Figure 3 shows the result. The shuffled coefficients are centred on zero with a width of 0.004, and none of the 10000 reaches the measured value of 0.0627 +/- 0.0009 (theory: 1/16 = 0.0625).",
  );
  {
    y -= 6;
    const a = axes({
      height: 180,
      xRange: [-0.02, 0.08],
      yRange: [0, 1600],
      xTicks: [-0.02, 0, 0.02, 0.04, 0.06, 0.08],
      yTicks: [0, 400, 800, 1200, 1600],
      xLabel: "Fitted theta0^2 coefficient (per radian squared)",
      yLabel: "Number of shuffled data sets",
      fmtX: (v) => v.toFixed(2),
    });
    const bin = 0.002;
    for (let c = -0.014; c <= 0.0141; c += bin) {
      const n = 10000 * bin * (1 / (0.004 * Math.sqrt(2 * Math.PI))) * Math.exp(-0.5 * (c / 0.004) ** 2);
      page.drawRectangle({ x: a.px(c - bin / 2), y: a.py(0), width: a.px(bin) - a.px(0) - 0.6, height: a.py(n) - a.py(0), color: rgb(0.62, 0.65, 0.72) });
    }
    page.drawLine({ start: { x: a.px(0.0627), y: a.py(0) }, end: { x: a.px(0.0627), y: a.py(1500) }, thickness: 1.6, color: BLUE });
    page.drawText("measured: 0.0627", { x: a.px(0.0627) - 78, y: a.py(1380), size: 9, font: sans, color: BLUE });
    page.drawText("shuffled labels (null)", { x: a.px(-0.018), y: a.py(1380), size: 9, font: sans, color: SOFT });
    caption(
      "Figure 3. Null test. Horizontal axis: fitted coefficient of theta0 squared, per radian squared. Vertical axis: number of shuffled data sets per bin, out of 10000. Grey histogram: fits after shuffling the amplitude labels. Vertical line: the fit to the real data. If the period did not depend on amplitude, the real value would fall inside the grey histogram.",
    );
  }

  // ----- Page 5: limits, novelty -----
  newPage();
  heading("6. Limits");
  para(
    "The measurement was made at one location, with one wire and one model of phone as the bob. Amplitudes above 60 degrees were not tested because the wire goes slack near 90 degrees. The amplitude falls during a run, so each point averages over a small range of angles; this averaging is included in the 0.5 degree uncertainty but would matter for longer runs. The value of g is limited by the length measurement and would not improve with more timing data. The result does not test the dependence of the period on mass, except through the drag control.",
  );
  heading("7. What is new");
  para(
    "Phone pendulum measurements of g have been described before with uncertainties near 1 to 2%, using a stopwatch app or the light sensor. Three things are new here. The timing uses parabolic peak fitting of the accelerometer trace, which gives 1 ms per swing and brings g to 0.3%. The amplitude is measured independently by video rather than assumed from the release position. And the null test of Figure 3 shows that the amplitude dependence is a property of the pendulum and not of the analysis. Together these let a classroom see the small-angle approximation fail, at the level of 0.5% at 15 degrees.",
  );
  heading("8. Conclusion");
  para(
    "A phone on a wire measures g to 0.3% and shows, with no free parameter, that the period of a pendulum grows with amplitude as the finite-amplitude series predicts. The small-angle formula is a good approximation below about 10 degrees, where the correction is under 0.2%, and is measurably wrong above it.",
  );
  heading("Data and reproducibility");
  para(
    "All 104 runs, the video frames used for the amplitude and the analysis script would be published with a real paper. This document is a synthetic fixture for software testing, released under CC0; no experiment was performed.",
    { color: SOFT },
  );

  return doc.save();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = resolve(process.argv[2] ?? "sample-paper.pdf");
  writeFileSync(out, await buildSamplePdf());
  console.log(`Wrote ${out}`);
}
