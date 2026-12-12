export interface AnswerTextSegment {
  text: string;
  format?: 'bullet';
  label?: string;
}

export function TextWithBullets({ text }: { text: string }) {
  const [intro, ...items] = text.split(/(?:^|[\s\u200b]+)[•●‣▪][\s\u200b]+/u);
  if (items.length < 2) return <p className="whitespace-pre-wrap leading-relaxed">{text}</p>;

  return (
    <div className="space-y-2 leading-relaxed">
      {intro && <p>{intro}</p>}
      <ul className="list-disc space-y-1.5 pl-5 marker:text-accent">
        {items.map((item, index) => <li key={index}>{item.trim()}</li>)}
      </ul>
    </div>
  );
}

export function AnswerText({ segments }: { segments: AnswerTextSegment[] }) {
  const blocks: { format?: 'bullet'; segments: AnswerTextSegment[] }[] = [];
  for (const segment of segments) {
    const last = blocks.at(-1);
    if (segment.format === 'bullet' && last?.format === 'bullet') {
      last.segments.push(segment);
    } else {
      blocks.push({ format: segment.format, segments: [segment] });
    }
  }

  return (
    <div className="space-y-3">
      {blocks.map(({ format, segments }, index) => format === 'bullet' ? (
        <ul key={index} className="list-disc space-y-3 pl-5 leading-relaxed marker:text-accent">
          {segments.map(({ label, text }, item) => (
            <li key={item} className="pl-1">
              {label && <strong className="block font-semibold text-ink">{label}</strong>}
              <span className="whitespace-pre-wrap">{text}</span>
            </li>
          ))}
        </ul>
      ) : (
        <TextWithBullets key={index} text={segments[0].text} />
      ))}
    </div>
  );
}
