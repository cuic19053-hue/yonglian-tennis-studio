const body = {
  Eye: "眼", Ear: "耳", Shoulder: "肩", Elbow: "肘", Wrist: "腕",
  Hip: "髋", Knee: "膝", Ankle: "踝",
};
export const names = { nose: "鼻", neck: "颈", root: "躯干中心" };
for (const [name, label] of Object.entries(body)) {
  names["left" + name] = "左" + label;
  names["right" + name] = "右" + label;
}
export const scenarios = {
  serve: "发球：核对挥拍侧手腕、肘部和球拍是否完整入画，记录可见的动作阶段。",
  groundstroke: "底线击球：核对挥拍侧手腕与肘部、双膝和脚步是否可见，记录拍面位置。",
};
export const expected = {
  serve: ["leftShoulder","rightShoulder","leftElbow","rightElbow","leftWrist","rightWrist","leftAnkle","rightAnkle"],
  groundstroke: ["leftElbow","rightElbow","leftWrist","rightWrist","leftHip","rightHip","leftKnee","rightKnee","leftAnkle","rightAnkle"],
};
export const lowThreshold = 0.5;
export const edgeThreshold = 0.04;
const normalized = value => Number.isFinite(value) && value >= 0 && value <= 1;

export function validatePeople(response) {
  const invalid = () => new Error("姿态服务返回的数据格式无效，请重新分析。");
  if (!Array.isArray(response?.people)) throw invalid();
  return response.people.map(person => {
    if (!Array.isArray(person?.joints)) throw invalid();
    const joints = person.joints.map(point => {
      if (typeof point?.name !== "string" || !normalized(point.x) ||
          !normalized(point.y) || !normalized(point.confidence)) throw invalid();
      const { name, x, y, confidence } = point;
      return { name, x, y, confidence };
    });
    return { joints };
  });
}
const describe = keys => keys.map(key => names[key] ?? key).join("、");

export function evidenceHints(people, scenario, scoreLabel = "置信度") {
  if (!people.length) return ["模型未返回人物，请在完整原片中人工核对主体与可见范围。"];
  const hints = [];
  if (people.length > 1) hints.push("本图返回多个人物，请核对哪位是海报主体。");
  people.forEach(({ joints }, index) => {
    const prefix = "人物 " + (index + 1) + " · ";
    const missing = expected[scenario].filter(name => !joints.some(joint => joint.name === name));
    const low = joints.filter(joint => joint.confidence < lowThreshold).map(joint => joint.name);
    const edge = joints.filter(joint => joint.confidence >= lowThreshold &&
      Math.min(joint.x, 1-joint.x, joint.y, 1-joint.y) < edgeThreshold).map(joint => joint.name);
    if (missing.length) hints.push(prefix + "缺少" + describe(missing) + "定位，请查看是否遮挡或出框。");
    if (low.length) hints.push(prefix + describe(low) + scoreLabel + "低于 50%，位置需人工复核。");
    if (edge.length) hints.push(prefix + describe(edge) + "距原图边缘不足 4%，请核对裁切。");
    if (!missing.length && !low.length && !edge.length) hints.push(prefix + "已定位本场景关注的关节。请在海报预览核对模板裁切范围。");
  });
  return hints;
}
