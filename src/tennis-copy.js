// Keep the full input in the draft. Native maxlength silently drops the end
// of a paste, which can remove a photographer or a restriction on use.
export const printLimits = {title:32,credit:72};
export const visibleText = value => /[^\s\p{Default_Ignorable_Code_Point}]/u.test(value);
export function printField(key, input) {
  const text = input.trim(), count = Array.from(text).length, limit = printLimits[key];
  const label = key==="title" ? "标题" : "摄影署名与许可";
  const excess = count - limit;
  const issue = excess>0 ? label+"超出 "+excess+" 字。已留全文，精简至 "+limit+" 字后再审定。" :
    text && !visibleText(text) ? label+"只有不可见字符，请检查。" : "";
  const placeholder = key==="title" ? "标题待修改" : "摄影署名待修改";
  return {count,limit,issue,print:issue ? placeholder : text};
}

const segments = granularity => typeof Intl.Segmenter === "function" ?
  new Intl.Segmenter("zh-CN",{granularity}) : null;
const graphemes = segments("grapheme"), words = segments("word");

// Short, two-line poster fields only. Compare actual canvas widths instead
// of splitting at a fixed character index. Prefer word and phrase boundaries.
export function balancedLines(text, width, measure) {
  if (!text) return [];
  if (measure(text)<=width) return [text];
  const units = graphemes ? Array.from(graphemes.segment(text),s=>s.segment) : Array.from(text);
  const breaks = new Set(words ? Array.from(words.segment(text),s=>s.index) : []);
  // Some browsers segment e.g. 公开赛 as two words. Keep event names together.
  const events = Array.from(text.matchAll(/(?:公开|资格|邀请|巡回|锦标|冠军|小组|淘汰|半决|总决|决)赛|[男女混][单双]打/gu));
  let best = [text], score = Infinity, i = 0;
  for (const unit of units) {
    i += unit.length;
    const a = text.slice(0,i).trimEnd(), b = text.slice(i).trimStart();
    if (!a || !b) continue;
    const left = measure(a), right = measure(b);
    const overflow = Math.max(0, left-width, right-width);
    let cost = Math.abs(left-right) + overflow*4;
    if (/[《〈「『“‘（【(]$/u.test(a) || /^[。！？、，：；…》〉」』”’）】),.!?:;]/u.test(b)) cost+=width*2;
    if (/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) && a.length+b.length===text.length) cost+=width*.7;
    if (breaks.size && !breaks.has(i)) cost+=width*.35;
    if (events.some(m=>i>m.index && i<m.index+m[0].length)) cost+=width*.45;
    if (cost < score) { score=cost; best=[a,b]; }
  }
  return best;
}
