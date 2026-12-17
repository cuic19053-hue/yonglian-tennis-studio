// Window vertices are clockwise in exported poster pixels, starting at the top left.
export const photoWindow = [
  { x: 811, y: 0 }, { x: 1500, y: 0 }, { x: 1500, y: 932 }, { x: 490, y: 932 },
];
export const posterFormats = {
  landscape: {width:1500, height:1000, window:photoWindow, anchorX:1090, composition:"photo in a diagonal window with separate typography"},
  portrait: {width:1080, height:1350, anchorX:540, composition:"full-width photo above an editorial title and credit panel", window:[
    {x:0,y:82}, {x:1080,y:82}, {x:1080,y:934}, {x:0,y:934},
  ]},
};
export const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export function frameMetrics(image, format = "landscape") {
  const layout = posterFormats[format];
  const [topLeft, topRight, , bottomLeft] = layout.window;
  const windowWidth = topRight.x - bottomLeft.x, windowHeight = bottomLeft.y - topLeft.y;
  const width = image.naturalWidth, height = image.naturalHeight;
  const scale = Math.max(windowWidth / width, windowHeight / height);
  // Fit inside a rectangle wholly to the right of the diagonal, with a small inset.
  const fitScale = Math.min((topRight.x - topLeft.x - 32) / width, (windowHeight - 32) / height);
  return { layout, windowWidth, windowHeight, width:width * scale, height:height * scale, minZoom:fitScale / scale };
}

export function photoPlacement(metrics, frame) {
  const width = metrics.width * frame.zoom, height = metrics.height * frame.zoom;
  const {layout, windowWidth, windowHeight} = metrics;
  const [topLeft, topRight, , bottomLeft] = layout.window;
  const minX = Math.min(bottomLeft.x, topRight.x - width);
  const minY = Math.min(topLeft.y, bottomLeft.y - height);
  const travelX = Math.abs(windowWidth - width), travelY = Math.abs(windowHeight - height);
  return { left:minX + travelX * frame.x, top:minY + travelY * frame.y,
    width, height, minX, minY, travelX, travelY, layout };
}

function positionAt(offset, min, travel) {
  return travel > 0.00001 ? clamp((offset - min) / travel) : 0.5;
}

export function positionPhoto(metrics, zoom, left, top) {
  const p = photoPlacement(metrics, { zoom, x:0, y:0 });
  return { zoom, x:positionAt(left, p.minX, p.travelX), y:positionAt(top, p.minY, p.travelY) };
}
export function fitPhoto(metrics) {
  const [topLeft, topRight, , bottomLeft] = metrics.layout.window;
  const zoom = metrics.minZoom;
  return positionPhoto(metrics, zoom, (topRight.x + topLeft.x - metrics.width * zoom) / 2,
    (topLeft.y + bottomLeft.y - metrics.height * zoom) / 2);
}
export function defaultFrame(metrics, focus, focusY = 0.5, zoom = 1) {
  if (focus == null) return fitPhoto(metrics);
  return positionPhoto(metrics, zoom, metrics.layout.anchorX - metrics.width * zoom * focus,
    metrics.layout.window[0].y + metrics.windowHeight / 2 - metrics.height * zoom * focusY);
}
export function zoomPhoto(metrics, frame, zoom) {
  const p = photoPlacement(metrics, frame);
  const factor = zoom / frame.zoom;
  // Keep the subject under the middle of the photo window during zoom.
  const cx = metrics.layout.anchorX, cy = metrics.layout.window[0].y + metrics.windowHeight / 2;
  return positionPhoto(metrics, zoom, cx - (cx - p.left) * factor, cy - (cy - p.top) * factor);
}
export function inPoster(point, p) {
  const x = p.left + point.x * p.width, y = p.top + point.y * p.height;
  const [topLeft, topRight, , bottomLeft] = p.layout.window;
  const edge = topLeft.x + (bottomLeft.x - topLeft.x) * (y - topLeft.y) / (bottomLeft.y - topLeft.y);
  return y >= topLeft.y - 1e-7 && y <= bottomLeft.y + 1e-7 && x >= edge - 1e-7 && x <= topRight.x + 1e-7;
}

// All rectangles use upright, normalized source coordinates, irrespective of layout.
export function rectangle(a, b) {
  return {left:Math.min(a.x,b.x), top:Math.min(a.y,b.y), right:Math.max(a.x,b.x), bottom:Math.max(a.y,b.y)};
}
export function corners({left,top,right,bottom}) {
  return [{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
}
export const edgeNames = {left:"左边", diagonal:"左斜边", top:"上边", right:"右边", bottom:"下边"};
export const safeInset = 16;

// Signed perpendicular distances in exported pixels. A convex window contains
// a rectangle iff it contains all four corners, including along the diagonal.
export function inspectRegion(bounds, p) {
  const [a,b,,d] = p.layout.window;
  const slope = (d.x-a.x)/(d.y-a.y);
  const left = p.left + p.width*bounds.left, top = p.top + p.height*bounds.top;
  const right = p.left + p.width*bounds.right, bottom = p.top + p.height*bounds.bottom;
  const gaps = {
    [slope ? "diagonal" : "left"]:(left - a.x - slope*(top-a.y))/Math.hypot(1,slope),
    top:top-a.y, right:b.x-right, bottom:d.y-bottom,
  };
  const edges = Object.keys(gaps).sort((x,y) => gaps[x]-gaps[y]);
  const crossed = edges.filter(edge => gaps[edge] < -1e-7);
  const gap = gaps[edges[0]];
  // Also test the horizontal separating axis when the left side is sloped.
  const outside = right <= a.x+slope*(Math.min(bottom,d.y)-a.y) || left >= b.x ||
    bottom <= a.y || top >= d.y;
  return {status:outside ? "outside" : crossed.length ? "partial" : "inside",
    crossed, nearest:edges[0], edgeClearancePx:gaps, clearancePx:Math.abs(gap) < 1e-7 ? 0 : gap,
    centerInPoster:inPoster({x:(bounds.left+bounds.right)/2,y:(bounds.top+bounds.bottom)/2},p)};
}

// Find the smallest translation at the current zoom that protects the supplied
// vertices. The left edge relaxes as the photo moves down. If translation alone
// cannot fit, reduce zoom, always checking the actual legal slider intervals.
export function protectFrame(metrics, frame, points, inset = safeInset) {
  if (!points.length) return frame;
  const [a,b,,d] = metrics.layout.window;
  const slope = (d.x-a.x)/(d.y-a.y);
  const solve = zoom => {
    const p = photoPlacement(metrics, zoomPhoto(metrics, frame, zoom));
    let topMin = p.minY, topMax = p.minY+p.travelY;
    let leftMin = -Infinity, leftMax = p.minX+p.travelX;
    for (const {x,y} of points) {
      topMin = Math.max(topMin, a.y+inset-y*p.height);
      topMax = Math.min(topMax, d.y-inset-y*p.height);
      leftMax = Math.min(leftMax, b.x-inset-x*p.width);
      leftMin = Math.max(leftMin, a.x+slope*(y*p.height-a.y)+inset*Math.hypot(1,slope)-x*p.width);
    }
    if (slope) topMin = Math.max(topMin, (leftMax-leftMin)/slope);
    const top = clamp(p.top,topMin,topMax);
    leftMin = Math.max(p.minX, leftMin+slope*top);
    if (topMin>topMax+1e-8 || leftMin>leftMax+1e-8) return null;
    return positionPhoto(metrics,zoom,clamp(p.left,leftMin,leftMax),top);
  };
  const sameSize = solve(frame.zoom);
  if (sameSize) return sameSize;
  let lo = metrics.minZoom, hi = frame.zoom, best = fitPhoto(metrics);
  for (let i=0; i<32; i++) {
    const mid = (lo+hi)/2, next = solve(mid);
    if (next) { lo = mid; best = next; }
    else hi = mid;
  }
  return best;
}

// Intersect the inverse-mapped window with the original unit square.
// This same outline drives the review mask and the exported review record.
export function sourceOutline(p) {
  let polygon = p.layout.window.map(({x,y}) => ({ x:(x-p.left)/p.width, y:(y-p.top)/p.height }));
  for (const [axis, limit] of [["x",0],["x",1],["y",0],["y",1]]) {
    const edges = [];
    const inside = point => limit === 0 ? point[axis] >= 0 : point[axis] <= 1;
    for (const [i, end] of polygon.entries()) {
      const start = polygon[(i + polygon.length - 1) % polygon.length];
      if (inside(start) !== inside(end)) {
        const t = (limit - start[axis]) / (end[axis] - start[axis]);
        edges.push({x:start.x + (end.x-start.x)*t, y:start.y + (end.y-start.y)*t});
      }
      if (inside(end)) edges.push(end);
    }
    polygon = edges;
  }
  return polygon.map(({x,y}) => ({ x:clamp(x), y:clamp(y) }));
}
