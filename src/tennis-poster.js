import { photoPlacement } from "./tennis-framing.js";
import { balancedLines, printField } from "./tennis-copy.js";
// The photograph is cropped only for the poster. Review always uses the full source.
export const references = {
  serve: {
    url: new URL("./assets/tennis-gulbis-serve.jpg", import.meta.url).href,
    label: "Ernests Gulbis · 发球", title: "发球观察手记",
    work: "Ernests Gulbis Serve 01", artist: "IvanAndreevich", license: "CC BY 3.0",
    licenseUrl: "https://creativecommons.org/licenses/by/3.0/",
    source: "https://commons.wikimedia.org/wiki/File:Ernests_Gulbis_Serve_01.jpg",
    sourceShort: "commons.wikimedia.org/wiki/File:Ernests_Gulbis_Serve_01.jpg", focus: 0.34,
  },
  groundstroke: {
    url: new URL("./assets/tennis-murray-forehand.jpg", import.meta.url).href,
    portraitCrop: {x:.5, y:.56, zoom:.81},
    label: "Andy Murray · 底线正手", title: "正手观察手记",
    work: "Andy Murray 2010 Forehand (3)", artist: "johnwnguyen", license: "CC BY 2.0",
    licenseUrl: "https://creativecommons.org/licenses/by/2.0/",
    source: "https://commons.wikimedia.org/wiki/File:Andy_Murray_2010_Forehand_(3).jpg",
    sourceShort: "commons.wikimedia.org/wiki/File:Andy_Murray_2010_Forehand_(3).jpg", focus: 0.5,
  },
};

const colors = {
  court: ["#103e32", "#cefa65", "#071f1b"],
  clay: ["#723520", "#ffcd82", "#371c17"],
  night: ["#173555", "#9edbec", "#101e30"],
};
const mono = '"SFMono-Regular", Menlo, Consolas, monospace';
const chinese = '"PingFang SC", "Microsoft YaHei", sans-serif';

function line(c, x1, y1, x2, y2, color, width = 2) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  c.stroke();
}

function ball(c, x, y, r, fill, seam) {
  c.save();
  c.translate(x, y);
  c.rotate(-0.48);
  c.beginPath(); c.arc(0, 0, r, 0, 2 * Math.PI); c.clip();
  c.fillStyle = fill; c.fillRect(-r, -r, 2*r, 2*r);
  c.strokeStyle = seam; c.lineWidth = r * 0.12;
  for (const side of [-1, 1]) {
    c.beginPath(); c.arc(side*r*1.32, 0, r, 0, 2*Math.PI); c.stroke();
  }
  c.restore();
}

// Both poster drawing and the review record use these exact line breaks.
// Keep only the latest measurements for each format while the user pans.
let measureContext;
const layouts = new Map();
export function typeset(format,title,credit) {
  const previous = layouts.get(format);
  if (previous && previous.title===title && previous.credit===credit) return previous.layout;
  const c = measureContext ??= document.createElement("canvas").getContext("2d");
  const portrait = format==="portrait";
  const event = printField("title",title).print;
  const length = Array.from(event).length;
  const size = portrait ? 92 : length > 18 ? 25 : length > 9 ? 36 : 48;
  const width = portrait ? 992 : 427;
  const measure = text=>c.measureText(text).width;
  c.font = (portrait ? "800 " : "750 ") + size + "px " + chinese;
  const titleLines = balancedLines(event,width,measure);
  const titleSize = Math.floor(size*width/Math.max(width,...titleLines.map(measure)));
  c.font = (portrait ? "500 20px " : "500 21px ") + chinese;
  const creditLines = credit===null ? null : balancedLines(
    printField("credit",credit).print || "摄影署名待补",portrait ? 792 : 1200,measure);
  const layout = {titleLines,titleSize,creditLines};
  layouts.set(format,{title,credit,layout});
  return layout;
}

// Optional duplicate glyph pass for channel proof only. Never paint guides on the poster.
function ink(c,trace,kind,...args) {
  c.fillText(...args);
  trace?.(c,kind,args);
}

function paintPortrait(c, source, design, base, accent, shadow, trace) {
  const {width, height, window} = source.metrics.layout;
  const photoBottom = window[2].y;
  const margin = 44, textWidth = width - margin * 2, footer = height - 110;
  c.textAlign = "left";
  ball(c, margin + 16, 41, 19, accent, base);
  c.fillStyle = "#fffdf2"; c.font = "bold 36px Arial, sans-serif";
  ink(c,trace,"题头","BASELINE STUDIO", margin + 53, 54);
  c.textAlign = "right"; c.fillStyle = accent; c.font = "600 25px " + mono;
  ink(c,trace,"题头","TENNIS FORM", width - margin, 50);

  c.fillStyle = "#f7f6eb"; c.fillRect(0, photoBottom, width, footer - photoBottom);
  c.fillStyle = accent; c.fillRect(0, photoBottom, width, 9);
  const serve = design.scenario === "serve";
  c.textAlign = "left"; c.fillStyle = base; c.font = "bold 25px " + mono;
  ink(c,trace,"题头",serve ? "SERVE STUDY" : "GROUNDSTROKE STUDY", margin, photoBottom + 60);
  if (design.date) {
    c.textAlign = "right"; ink(c,trace,"标题",design.date.replaceAll("-", "."), width - margin, photoBottom + 60);
  }
  line(c, margin, photoBottom + 82, width - margin, photoBottom + 82, base, 2);
  const {titleLines:rows,titleSize:size,creditLines} = design.typesetting;
  c.font = "800 " + size + "px " + chinese;
  c.textAlign = "left"; c.textBaseline = "middle";
  const center = (photoBottom + 82 + footer) / 2;
  rows.forEach((row, i) => ink(c,trace,"标题",row, margin, center + (i - (rows.length - 1) / 2) * (size + 5),textWidth));
  c.textBaseline = "alphabetic";

  c.fillStyle = shadow; c.fillRect(0, footer, width, height - footer);
  c.fillStyle = "#f6f5e9"; c.font = "500 23px " + chinese;
  if (source.ref) {
    const ref = source.ref;
    c.font = "600 26px " + chinese;
    ink(c,trace,"署名",ref.work + "   /   " + ref.artist + "   /   " + ref.license, margin, footer + 36, textWidth);
    c.fillStyle = "#cbdbcf"; c.font = "500 20px " + mono;
    ink(c,trace,"署名",ref.sourceShort, margin, footer + 67, textWidth-200);
    ink(c,trace,"署名",ref.licenseUrl.replace("https://", "")+" · framed & typeset", margin, footer + 94, textWidth-200);
  } else {
    c.font = "500 20px " + chinese;
    creditLines.forEach((row, i) => ink(c,trace,"署名",row, margin, footer + (creditLines.length === 1 ? 65 : 43 + i * 32),textWidth-200));
  }
}

function stamp(c, review, right, baseline, accent, trace) {
  if (!review) return;
  c.save();
  c.textAlign = "right"; c.fillStyle = accent;
  c.font = "600 18px " + chinese;
  ink(c,trace,"版号",{pending:"审片稿",reject:"退修稿",pass:"MT02"}[review.decision],right,baseline-24);
  c.font = "600 16px " + mono;
  ink(c,trace,"版号",review.id,right,baseline,175);
  c.restore();
}

export function paintPoster(canvas, source, design, review, trace) {
  const {width, height, window:photoWindow} = source.metrics.layout;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width; canvas.height = height;
  }
  // Keep rasterization stable for repeated PNG readback. In Chromium the
  // accelerated path can change glyph antialiasing after a canvas resize.
  const c = canvas.getContext("2d",{willReadFrequently:true});
  c.textAlign = "left"; c.textBaseline = "alphabetic";
  const [base, accent, shadow] = colors[design.palette];
  const { image, ref } = source;
  c.fillStyle = base; c.fillRect(0, 0, width, height);

  const placement = photoPlacement(source.metrics, design.framing);
  c.save();
  c.beginPath();
  photoWindow.forEach(({x,y}, i) => i ? c.lineTo(x,y) : c.moveTo(x,y));
  c.closePath(); c.clip();
  c.fillStyle = shadow; c.fillRect(0,0,width,height);
  c.drawImage(image, placement.left, placement.top, placement.width, placement.height);
  c.restore();

  if (design.format === "portrait") {
    paintPortrait(c, source, design, base, accent, shadow, trace);
    stamp(c,review,width-44,height-16,accent,trace);
    return;
  }

  // Keep title, rule and all template graphics outside the actual photo area.
  const [topEdge, , , bottomEdge] = photoWindow;
  c.save(); c.beginPath(); c.moveTo(0,0); c.lineTo(topEdge.x,topEdge.y);
  c.lineTo(bottomEdge.x,bottomEdge.y); c.lineTo(0,bottomEdge.y); c.closePath(); c.clip();
  for (let x=-350; x<650; x+=55) line(c, x, 932, x+161, 470, "#ccebb41b", 1.5);
  for (let y=630; y<=932; y+=57) line(c, 0,y, 700,y,"#ccebb41b",1.5);
  line(c,topEdge.x,topEdge.y,bottomEdge.x,bottomEdge.y,accent,14);
  c.fillStyle = accent; c.fillRect(57,59,53,5);
  c.fillStyle = "#f1f6e9"; c.font = '600 20px ' + mono;
  ink(c,trace,"题头","BASELINE   /   PHOTO SERIES",57,109);
  c.save(); c.translate(41,0); c.transform(1,0,-.065,1,0,0);
  c.font = '1000 157px "Arial Black", "Helvetica Neue", Arial, sans-serif';
  c.fillStyle = "#faf9e9"; ink(c,trace,"题头","TENNIS",22,377,628);
  c.font = '1000 181px "Arial Black", "Helvetica Neue", Arial, sans-serif';
  c.fillStyle = accent; ink(c,trace,"题头","FORM",33,522,589); c.restore();
  const caption = design.scenario === "serve" ? "SERVE STUDY" : "GROUNDSTROKE STUDY";
  line(c,58,579,109,579,accent,3);
  c.fillStyle = "#e2ebd8"; c.font = '600 19px ' + mono; ink(c,trace,"题头",caption,126,587);
  ball(c,96,696,36,accent,base);
  for (let n=0;n<3;n++) line(c,34-n*9,724+n*7,60-n*7,710+n*7,accent,2);

  c.textAlign = "left"; c.fillStyle = "#fffdf2";
  const {titleLines:rows,titleSize:size,creditLines} = design.typesetting;
  if (rows.length) {
    c.font = '750 ' + size + 'px ' + chinese;
    rows.forEach((row, i) => ink(c,trace,"标题",row,57,832 - (rows.length-1-i)*(size+5),427));
  }
  if (design.date) {
    c.fillStyle = accent; c.font = '600 23px ' + mono;
    ink(c,trace,"标题",design.date.replaceAll("-","."),58,879);
  }
  c.restore();
  c.textAlign = "left"; c.fillStyle = shadow; c.fillRect(0,932,width,68);
  c.fillStyle = "#e2eada"; c.font = '500 17px ' + mono;
  if (ref) {
    ink(c,trace,"署名",ref.work + "  /  " + ref.artist + "  /  " + ref.license + "  /  framed & typeset",28,960);
    c.fillStyle = "#c2cfbb"; c.font = '500 15px ' + mono;
    ink(c,trace,"署名",ref.sourceShort + "   ·   " + ref.licenseUrl.replace("https://",""),28,984);
  } else {
    c.font = '500 21px ' + chinese;
    creditLines.forEach((row,i)=>ink(c,trace,"署名",row,32,creditLines.length===1 ? 974 : 959+i*26,1200));
  }
  stamp(c,review,width-32,height-16,accent,trace);
}
