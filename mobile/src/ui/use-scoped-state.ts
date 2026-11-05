/** Keep task-local UI state while retaining the header and native editor. */
import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

export function useScopedState<T>(
  scope: string,
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  const initialValue = useRef(initial).current;
  const [values, setValues] = useState(() => new Map<string, T>());
  const value = values.has(scope) ? values.get(scope)! : initialValue;
  // Capture the scope, so delayed uploads/cancellation never write into another task.
  const update = useCallback<Dispatch<SetStateAction<T>>>(
    next => {
      setValues(previous => {
        const current = previous.has(scope)
          ? previous.get(scope)!
          : initialValue;
        const result =
          typeof next === 'function'
            ? (next as (value: T) => T)(current)
            : next;
        if (Object.is(current, result)) return previous;
        const changed = new Map(previous);
        changed.set(scope, result);
        return changed;
      });
    },
    [scope, initialValue],
  );
  return [value, update];
}
