import { readFile, writeFile } from 'node:fs/promises';
import { buildCourseMap, courseDirectory } from '../mate4145.ts';

/** Regenerates MATE4145/MAPA_DEL_CURSO.md from MATE4145/00_INDICE.md. */
const index = await readFile(`${courseDirectory}/00_INDICE.md`, 'utf8');
await writeFile(`${courseDirectory}/MAPA_DEL_CURSO.md`, buildCourseMap(index));
console.log('MATE4145/MAPA_DEL_CURSO.md updated.');
