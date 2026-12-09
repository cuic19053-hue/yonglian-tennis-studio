// Poster units are pixels on the exported 1500 × 1000 canvas.
// The photo window has a straight diagonal left edge, with all type outside it.
export const photoWindow = [
  { x: 811, y: 0 }, { x: 1500, y: 0 }, { x: 1500, y: 932 }, { x: 490, y: 932 },
];
const [topLeft, topRight, , bottomLeft] = photoWindow;
const windowWidth = topRight.x - bottomLeft.x, windowHeight = bottomLeft.y;
export const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export function frameMetrics(image) {
  const width = image.naturalWidth, height = image.naturalHeight;
  const scale = Math.max(windowWidth / width, windowHeight / height);
  // Fit inside a rectangle wholly to the right of the diagonal, with a small inset.
  const fitScale = Math.min((topRight.x - topLeft.x - 32) / width, (windowHeight - 32) / height);
  return { width:width * scale, height:height * scale, minZoom:fitScale / scale };
}

export function photoPlacement(metrics, frame) {
  const width = metrics.width * frame.zoom, height = metrics.height * frame.zoom;
  const minX = Math.min(bottomLeft.x, topRight.x - width);
  const minY = Math.min(0, windowHeight - height);
  const travelX = Math.abs(windowWidth - width), travelY = Math.abs(windowHeight - height);
  return { left:minX + travelX * frame.x, top:minY + travelY * frame.y,
    width, height, minX, minY, travelX, travelY };
}

function positionAt(offset, min, travel) {
  return travel > 0.00001 ? clamp((offset - min) / travel) : 0.5;
}

export function positionPhoto(metrics, zoom, left, top) {
  const p = photoPlacement(metrics, { zoom, x:0, y:0 });
  return { zoom, x:positionAt(left, p.minX, p.travelX), y:positionAt(top, p.minY, p.travelY) };
}
export function fitPhoto(metrics) {
  const zoom = metrics.minZoom;
  return positionPhoto(metrics, zoom, (topRight.x + topLeft.x - metrics.width * zoom) / 2,
    (windowHeight - metrics.height * zoom) / 2);
}
export function defaultFrame(metrics, focus) {
  if (focus == null) return fitPhoto(metrics);
  return positionPhoto(metrics, 1, 1090 - metrics.width * focus, (windowHeight - metrics.height)/2);
}
export function zoomPhoto(metrics, frame, zoom) {
  const p = photoPlacement(metrics, frame);
  const factor = zoom / frame.zoom;
  // Keep the subject under the middle of the photo window during zoom.
  return positionPhoto(metrics, zoom, 1090 - (1090 - p.left) * factor, 466 - (466 - p.top) * factor);
}
export function inPoster(point, p) {
  const x = p.left + point.x * p.width, y = p.top + point.y * p.height;
  const edge = topLeft.x + (bottomLeft.x - topLeft.x) * (y / windowHeight);
  return y >= -1e-7 && y <= windowHeight + 1e-7 && x >= edge - 1e-7 && x <= topRight.x + 1e-7;
}

// Intersect the inverse-mapped window with the original unit square.
// This same outline drives the review mask and the exported review record.
export function sourceOutline(p) {
  let polygon = photoWindow.map(({x,y}) => ({ x:(x-p.left)/p.width, y:(y-p.top)/p.height }));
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
