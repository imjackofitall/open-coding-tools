/** shlex.quote: the word as is when it is safe in a shell, else in single quotes. */
export const q = (s: string) => (!s ? "''" : /[^\w@%+=:,./-]/.test(s) ? `'${s.replaceAll("'", `'"'"'`)}'` : s);
