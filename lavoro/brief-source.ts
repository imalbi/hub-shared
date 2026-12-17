import type { BriefSourceCapability } from '../../apps/server/src/core/capabilities.ts';
import { todoDeadlines, type MailTodoRow } from './mail-todos.ts';

/** Publishes the mail "Da fare" of a single day to the Brief; `todoDeadlines` keeps its own rules. */
export function createLavoroBriefSource(read: () => readonly MailTodoRow[]): BriefSourceCapability {
  return {
    items(day) {
      return todoDeadlines(read(), day, day).map((todo) => ({
        text: `Da fare: ${todo.ask} (${todo.sender})`,
        time: null,
      }));
    },
  };
}
