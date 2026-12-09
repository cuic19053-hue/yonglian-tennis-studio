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

export function paintPoster(canvas, source, design) {
  const c = canvas.getContext("2d");
  const [base, accent, shadow] = colors[design.palette];
  const { image, ref } = source;
  const width = canvas.width, height = canvas.height;
  c.fillStyle = base; c.fillRect(0, 0, width, height);

  // Use a diagonal photo window, retaining the complete candidate in the proofing view.
  c.save(); c.beginPath();
  c.moveTo(811,0); c.lineTo(width,0); c.lineTo(width,932); c.lineTo(490,932); c.closePath(); c.clip();
  const windowX = 490, windowWidth = width - windowX, windowHeight = 932;
  const scale = Math.max(windowWidth / image.naturalWidth, windowHeight / image.naturalHeight);
  const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
  const photoX = Math.max(width - w, Math.min(windowX, 1090 - w * (ref?.focus ?? 0.5)));
  c.drawImage(image, photoX, (windowHeight-h)*0.5, w, h);
  const fade = c.createLinearGradient(0,570,0,932);
  fade.addColorStop(0,"#06161200"); fade.addColorStop(1,"#061612c7");
  c.fillStyle = fade; c.fillRect(windowX,570,windowWidth,362); c.restore();

  // Original typographic composition and court linework.
  c.save();
  for (let x=-350; x<650; x+=55) line(c, x, 932, x+161, 470, "#ccebb41b", 1.5);
  for (let y=630; y<=932; y+=57) line(c, 0,y, 490+(932-y)*.344,y,"#ccebb41b",1.5);
  c.restore();
  line(c,817,0,496,932,accent,10);
  c.fillStyle = accent; c.fillRect(57,59,53,5);
  c.fillStyle = "#f1f6e9"; c.font = '600 20px ' + mono;
  c.fillText("BASELINE   /   PHOTO SERIES",57,109);
  c.save(); c.translate(41,0); c.transform(1,0,-.065,1,0,0);
  c.font = '1000 157px "Arial Black", "Helvetica Neue", Arial, sans-serif';
  c.fillStyle = "#faf9e9"; c.fillText("TENNIS",22,377,667);
  c.font = '1000 181px "Arial Black", "Helvetica Neue", Arial, sans-serif';
  c.fillStyle = accent; c.fillText("FORM",33,522,589); c.restore();
  const caption = design.scenario === "serve" ? "SERVE STUDY" : "GROUNDSTROKE STUDY";
  line(c,58,579,109,579,accent,3);
  c.fillStyle = "#e2ebd8"; c.font = '600 19px ' + mono; c.fillText(caption,126,587);
  ball(c,117,798,52,accent,base);
  for (let n=0;n<3;n++) line(c,35-n*13,837+n*9,66-n*11,820+n*9,accent,3);

  c.textAlign = "right"; c.fillStyle = "#fffdf2";
  if (design.title) {
    let size = 52;
    c.font = '800 ' + size + 'px ' + chinese;
    while (c.measureText(design.title).width > 830 && size > 22) {
      size--; c.font = '800 ' + size + 'px ' + chinese;
    }
    c.shadowColor = "#081812ad"; c.shadowBlur = 8;
    c.fillText(design.title,width-48,design.date ? 824 : 868,830);
    c.shadowBlur = 0;
  }
  if (design.date) {
    c.fillStyle = accent; c.font = '600 27px ' + mono;
    c.fillText(design.date.replaceAll("-","."),width-48,873);
  }

  c.textAlign = "left"; c.fillStyle = shadow; c.fillRect(0,932,width,68);
  c.fillStyle = "#e2eada"; c.font = '500 17px ' + mono;
  if (ref) {
    c.fillText(ref.work + "  /  " + ref.artist + "  /  " + ref.license + "  /  cropped & typeset",28,960);
    c.fillStyle = "#c2cfbb"; c.font = '500 15px ' + mono;
    c.fillText(ref.sourceShort + "   ·   " + ref.licenseUrl.replace("https://",""),28,984);
  } else if (source.creditLine) {
    c.font = '500 21px ' + chinese;
    c.fillText(source.creditLine, 32, 974, 1328);
  } else {
    c.fillText("BASELINE STUDIO   /   TENNIS PHOTOGRAPHY",32,974);
  }
  c.fillStyle = accent; c.fillRect(1394,957,70,6); c.fillRect(1422,972,42,6);
}
