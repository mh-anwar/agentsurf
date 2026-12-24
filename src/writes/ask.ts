// The one place where a person is asked. Whoever can show a question (MCP's own dialog, a web page) passes a function
// of this kind with the run (RunOptions.ask); nobody else needs to know how. Without one the answer is 'later': the
// agent gets the question as text, with a token that approves exactly this once.

export interface Question {
  /** confirm('token') gives the same approval later */
  token: string;
  /** purchase, payment, transfer, deletion, sending, cancellation */
  kind: string;
  /** for the person: what is about to be sent, where to, with which fields (secrets masked), and what is known of an earlier try */
  text: string;
  /** what the page wrote is part of `text`: show it as text, never as markup */
  origin?: string;
}

export type Answer = 'yes' | 'no' | 'later';
export type Ask = (q: Question) => Promise<Answer>;
