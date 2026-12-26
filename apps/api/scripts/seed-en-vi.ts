/**
 * Optional CLI helper to convert a Kaikki / Wiktionary EN-VI JSONL dump
 * into chunked SQL statements for `wrangler d1 execute DICT_DB --file=...`.
 *
 * Usage:
 *   node --experimental-strip-types scripts/seed-en-vi.ts path/to/en-vi.jsonl out.sql
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline';

function sqlEscape(str: string): string {
  return `'${str.replace(/'/g, "''")}'`;
}

async function main() {
  const [, , inputPath, outputPath] = process.argv;
  if (!inputPath || !outputPath) {
    console.error('Usage: seed-en-vi.ts <input.jsonl> <output.sql>');
    process.exit(1);
  }

  const rl = createInterface({ input: createReadStream(inputPath, 'utf8'), crlfDelay: Infinity });
  const out = createWriteStream(outputPath, 'utf8');
  const now = Date.now();
  let count = 0;

  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as {
        word?: string;
        pos?: string;
        ipa?: string;
        glosses?: string[];
      };
      const word = entry.word?.trim();
      if (!word || word.length > 80 || !entry.glosses?.length) continue;
      const headword = word.toLowerCase();
      const senses = JSON.stringify([{ pos: entry.pos || 'other', vi: entry.glosses.slice(0, 5) }]);
      out.write(
        `INSERT OR REPLACE INTO en_vi_dict (headword, display_word, ipa, senses_json, freq_rank, updated_at) VALUES (${sqlEscape(headword)}, ${sqlEscape(word)}, ${entry.ipa ? sqlEscape(entry.ipa) : 'NULL'}, ${sqlEscape(senses)}, NULL, ${now});\n`,
      );
      count++;
    } catch {
      // Skip malformed lines
    }
  }

  out.end();
  console.log(`Generated ${count} en_vi_dict inserts -> ${outputPath}`);
}

void main();
