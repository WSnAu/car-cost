const byChrono = (a, b) =>
  a.date.localeCompare(b.date) ||
  (a.odometer || 0) - (b.odometer || 0) ||
  (a.createdAt || 0) - (b.createdAt || 0);

// 油耗计算（加满法）
// 以一次“加满”为起点，到下一次“加满”为一段：
//   段油耗 = 段内（不含起点、含终点）所有加油升数 ÷ 里程差 × 100
// 中间未加满的记录累计进下一段。第一次加满之前的记录不参与计算。
export function computeFuel(records) {
  const fuels = records
    .filter(r => r.type === 'fuel' && r.odometer > 0 && r.liters > 0)
    .sort(byChrono);

  const segments = [];
  let base = null, prevOdo = null, liters = 0, cost = 0;
  for (const r of fuels) {
    if (base && (r.odometer < prevOdo || (r.full && r.odometer <= base.odometer))) {
      // 换车或里程表归零时断链，避免跨表计算；保留同里程补满累加
      base = r.full ? r : null;
      prevOdo = r.full ? r.odometer : null;
      liters = 0;
      cost = 0;
      continue;
    }
    if (base) { liters += r.liters; cost += r.amount; prevOdo = r.odometer; }
    if (r.full) {
      if (base && r.odometer > base.odometer) {
        const distance = r.odometer - base.odometer;
        segments.push({
          id: r.id, date: r.date, from: base.odometer, to: r.odometer,
          distance, liters, cost,
          l100: liters / distance * 100,
          costPerKm: cost / distance,
        });
      }
      base = r; prevOdo = r.odometer; liters = 0; cost = 0;
    }
  }
  return { segments, byId: new Map(segments.map(s => [s.id, s])) };
}

export function averageFuel(segments) {
  const distance = segments.reduce((a, s) => a + s.distance, 0);
  if (!distance) return null;
  const liters = segments.reduce((a, s) => a + s.liters, 0);
  const cost = segments.reduce((a, s) => a + s.cost, 0);
  return { distance, liters, cost, l100: liters / distance * 100, costPerKm: cost / distance };
}

// 累计估算法：没有“加满”标记时，用一段连续加油的总升数 ÷ 总里程估算平均油耗。
// 与加满法的区别：加满法能给出每段精确油耗，累计法只能给区间平均。
// 误差来自首末两次加油时油箱液位差（不超过一箱油），里程越长越准。
// 里程表回退（换车、表归零）时按新的一段链计算，避免里程差为负。
export function computeOverall(records) {
  const list = records
    .filter(r => r.type === 'fuel' && r.odometer > 0 && r.liters > 0)
    .sort(byChrono);

  let distance = 0, liters = 0, cost = 0, count = 0;
  let chain = [];
  const flush = () => {
    if (chain.length >= 2) {
      const d = chain[chain.length - 1].odometer - chain[0].odometer;
      if (d > 0) {
        // 不含区间首次加油，避免把加油前的油箱余量算进消耗
        for (let i = 1; i < chain.length; i++) {
          liters += chain[i].liters;
          cost += chain[i].amount;
          count += 1;
        }
        distance += d;
      }
    }
    chain = [];
  };
  for (const r of list) {
    if (chain.length && r.odometer < chain[chain.length - 1].odometer) flush();
    chain.push(r);
  }
  flush();
  if (!distance) return null;
  return { distance, liters, cost, count, l100: liters / distance * 100, costPerKm: cost / distance };
}
