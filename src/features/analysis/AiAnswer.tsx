/** Einfache Darstellung einer KI-Antwort (Absätze, Listen, **fett**), ohne HTML einzuschleusen. */
export function AiAnswer({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return (
    <div className="ai-answer">
      {blocks.map((block, i) => {
        const lines = block.split('\n');
        const isList = lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l));
        if (isList) {
          return (
            <ul key={i}>
              {lines.map((l, j) => (
                <li key={j}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>
              ))}
            </ul>
          );
        }
        const heading = /^#{1,6}\s+/.test(block);
        const content = lines.map((l) => l.replace(/^#{1,6}\s+/, '')).join('\n');
        return heading ? <h3 key={i}>{inline(content)}</h3> : <p key={i}>{inline(content)}</p>;
      })}
    </div>
  );
}

function inline(s: string) {
  const parts = s.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : p));
}
