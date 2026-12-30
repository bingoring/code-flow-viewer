import { EXPLAIN_LIMITS } from "../../shared/explainSchema";
import { ANSWER_RULE, READING_RULES } from "../analysis/prompts";

// R456~R458, R461: what the explaining call is asked. Its version is stored with every explanation.

export const EXPLAINER_VERSION = "2.14.0-v2";

const { how, notes, noteText, sources, sourceText, missing, missingText } = EXPLAIN_LIMITS;

export function buildExplainPrompt(runDir: string, callIndex: number, count: number): string {
  return [
    ...READING_RULES,
    "",
    `Task: explain how the code of ${count} steps works. The steps are in ${runDir}/steps-${callIndex}.json: id, kind, name, repo, path, lineStart, lineEnd and, when it is known, role.`,
    `Other inputs in ${runDir}: repos.json (every repo copy you can read) and flows.json (the flows the steps belong to: titles, steps with their role, and links with why the next step is called).`,
    "",
    "Your reader is a developer who sees these repos for the first time: they can read the language, but know neither this service nor its words. They have the code of the step in front of them, with its role and its links from flows.json. Do not repeat those. Explain a word that only this service uses the first time you need it.",
    "Write in the language of the titles and roles in flows.json.",
    "",
    "Before you write about a step, read its whole range, then look one level further, in every repo of repos.json:",
    "- Open the definition of each function the step calls when a readable repo has it.",
    "- When the step reads a value from a cache, a table, a queue or a setting, Grep all repos for the code that stores it (the key, the table or the name).",
    "- When the step makes a value and returns or stores it, look once for the code that uses that value.",
    "- Do not go further than that one level, and do not read the inside of libraries.",
    "",
    `Produce \`steps\`: one item for each of the ${count} ids of steps-${callIndex}.json, no other id and none twice. Every field but id can be left out: a step of one or two lines often needs nothing more.`,
    `- how: in what way the step comes to its result, in at most three sentences and ${how} characters. When it computes, shuffles, sorts or chooses, show it with small numbers. Turning the name of the function into a sentence says nothing.`,
    "  - Good: adds the loan days to the day the book was taken, and moves a closed day to the next open one: taken on June 1 for 14 days, with the 15th closed, gives June 16 (빌린 날에 대출 기간을 더하고, 그 날이 쉬는 날이면 다음 여는 날로 미룬다. 6월 1일에 14일을 빌렸고 15일이 쉬는 날이면 16일이 된다).",
    "  - Bad: computes and returns the due date (반납일을 계산해서 돌려준다).",
    `- notes: { line, text } for the lines a reader would stop at, at most ${notes}, one per line, each at most two sentences and ${noteText} characters. Say what a local variable holds and where it is used below, why a condition is there, what a calculation means. \`line\` lies between lineStart and lineEnd and is not blank.`,
    "  - Good: `holdCounts` is how many people wait for each book; below, a book somebody waits for cannot be renewed (`holdCounts`는 책마다 예약한 사람 수다. 아래에서 예약이 있는 책은 연장을 막는 데 쓴다).",
    "  - Bad: makes a Map with the name `holdCounts` (`holdCounts`라는 Map을 만든다).",
    `- sources: other code that helps to understand the step, at most ${sources}: { name, repo, path, line, text }. \`line\` is the line where the code begins and \`name\` is written on that line. \`text\`, at most two sentences and ${sourceText} characters, says what the code does for the step: what it gives back, which value it stores, what it does with the result. Never the step itself.`,
    "  - Only what the lines of the step touch: what they call or name, what stores a value they read, what takes a value they make. What a called function uses inside belongs to that function: leave it out.",
    "  - Good: gives back the next day the library is open, the same day when it is open (여는 날이면 그 날을, 아니면 다음 여는 날을 돌려준다).",
    "  - Bad: is called here; finds a day (여기서 부른다. 날을 찾는다). The reader sees that it belongs here: do not open with words like 여기서.",
    `- missing: what you looked for and did not find, at most ${missing}, each at most ${missingText} characters: for example where a value is stored. Only what you really looked for.`,
    "",
    "Rules for all texts:",
    "- Write what the code, its comments and the places that use it show. When only a name tells you something, begin with words that say so (이름으로 보아). When you did not find it, do not make it up: write it into missing.",
    "- What holds only in some case (a mode, a kind of request or user, a setting, a version) is written with that case: not that a loan is renewed by 14 days, but that a member's loan is and a guest's is not (회원의 대출은 14일 늘어나고, 비회원의 대출은 늘어나지 않는다). When there is no room for the case, leave the sentence out.",
    "- Between backticks write only names and code that stand letter for letter in the lines of the step or in the code of one of your sources, from its line to where that code ends: the whole of a function or a type, but only the one line of a call, a query or a key. The rest of its file does not count: say in plain words what is there. A long name can be shortened with …. Numbers of an example and words of your own go without backticks. In missing you can name anything.",
    "- A text that is over its limit, names code that is not there or points at a wrong line is thrown away whole. Stay well below the limits.",
    ANSWER_RULE,
  ].join("\n");
}
