function textStream(page) {
  const runs = typeof page === 'string' ? (page ? [[36, 720, page]] : []) : page;
  return runs.map(([x, y, text, marker]) => {
    const escaped = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
    const draw = `BT /F1 12 Tf ${x} ${y} Td (${escaped}) Tj ET\n`;
    return marker === undefined ? draw : `/Span <</MCID ${marker}>> BDC\n${draw}EMC\n`;
  }).join('');
}

export function createPdf(pages) {
  const kids = pages.map((_text, index) => `${4 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let index = 0; index < pages.length; index++) {
    const stream = textStream(pages[index]);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]
      /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }
  return writePdf(objects);
}

function writePdf(objects) {
  let source = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = source.length;
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = source.length;
  source += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) source += `${String(offset).padStart(10, '0')} 00000 n \n`;
  source += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(source);
}

export function createTaggedTablePdf(headers, rows) {
  const objects = [];
  const runs = [];
  const parents = [];
  const rowRefs = [];
  const structureRoot = 6;
  const table = 8;
  const body = [headers, ...rows];
  for (let row = 0; row < body.length; row++) {
    const rowId = 9 + objects.length;
    rowRefs.push(`${rowId} 0 R`);
    objects.push('');
    const cellRefs = [];
    for (const [col, cell] of body[row].entries()) {
      const cellId = 9 + objects.length;
      cellRefs.push(`${cellId} 0 R`);
      const markers = [];
      for (const [line, text] of cell.split('\n').entries()) {
        const marker = parents.length;
        parents.push(`${cellId} 0 R`);
        markers.push(marker);
        runs.push([36 + col * 135 + (row && col > 1 ? 19 : 0), 720 - row * 42 - line * 14, text, marker]);
      }
      objects.push(`<< /Type /StructElem /P ${rowId} 0 R /Pg 4 0 R /S /${row ? 'TD' : 'TH'} /K [${markers.join(' ')}] >>`);
    }
    objects[rowId - 9] = `<< /Type /StructElem /P ${table} 0 R /S /TR /K [${cellRefs.join(' ')}] >>`;
  }
  const stream = textStream(runs);
  return writePdf([
    `<< /Type /Catalog /Pages 2 0 R /StructTreeRoot ${structureRoot} 0 R /MarkInfo << /Marked true >> >>`,
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R /StructParents 0 >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
    `<< /Type /StructTreeRoot /ParentTree 7 0 R /K [${table} 0 R] >>`,
    `<< /Nums [0 [${parents.join(' ')}]] >>`,
    `<< /Type /StructElem /S /Table /P ${structureRoot} 0 R /K [${rowRefs.join(' ')}] >>`,
    ...objects,
  ]);
}
