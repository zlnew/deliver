/** Gives a function that replaces one text in one file of the copy, and that gives one to undo it. */
export function copyRepo(to: string): (path: string, from: string, into: string) => () => void;
