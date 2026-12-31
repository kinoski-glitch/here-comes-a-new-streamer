// 本物の会社には絶対につながない、AI とのつなぎ目。http は fakeFetch()
import { Gemini } from '../../src/analysis/gemini.js';
import { Claude } from '../../src/analysis/claude.js';
import { OpenAi } from '../../src/analysis/openai.js';

const KINDS = { gemini: Gemini, claude: Claude, openai: OpenAi };
export const fakeAi = (http) => (id, apiKey) => new KINDS[id]({ apiKey, fetchImpl: http.fetchImpl });
