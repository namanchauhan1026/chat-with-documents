export function equipmentTable(labels, { wrapFirst = false, shiftLast = false } = {}) {
  const runs = [[36, 745, 'Equipment performance report.'], [36, 700, 'Machine'], [250, 700, 'Throughput (kg/h)'],
    [430, 700, 'Pressure (bar)']];
  let y = 680;
  for (const [index, label] of labels.entries()) {
    const wrapped = wrapFirst && index === 0;
    const [first, ...continuation] = label.split(' ');
    runs.push([36, y, wrapped ? first : label], [250, y, index === 0 ? '42' : '55'],
      [shiftLast && index === labels.length - 1 ? 465 : 430, y, '8']);
    if (wrapped) runs.push([36, y - 12, continuation.join(' ')]);
    y -= wrapped ? 35 : 22;
  }
  return runs;
}

export function equipmentReport() {
  return [
    '',
    equipmentTable(['Dryer A', 'Dryer B']),
    ...Array.from({ length: 32 }, (_, index) => equipmentTable(
      Array.from({ length: 8 }, (_, row) => `Bench ${index + 1} Station ${row + 1}`),
    )),
    equipmentTable(['Powder Mixer', 'Blender C'], { wrapFirst: true }),
    equipmentTable(['Prototype C', 'Prototype D'], { shiftLast: true }),
  ];
}
