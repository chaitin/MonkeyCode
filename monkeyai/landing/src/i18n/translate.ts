export type Messages = Record<string, string> | null;

export function translator(messages: Messages) {
  return (source: string) => {
    if (!messages || !/\p{Script=Han}/u.test(source) || source === '百智办公') return source;
    const text = messages[source];
    if (!text) throw new Error('Missing landing translation: ' + source);
    return text;
  };
}
