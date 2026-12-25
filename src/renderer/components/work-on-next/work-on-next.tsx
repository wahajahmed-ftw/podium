import type { WorkOnNext } from '@core/progress/progress';
import { FOCUS_LABEL } from '../../format/format';

/** Home and History: the most common next focus lately, and a way straight into practice.
 * `primary`: the button is the screen's one jade action (History); on Home that is Spin a topic. */
export function WorkOnNextCard({ work, onPractise, primary }: { work: WorkOnNext; onPractise: () => void; primary?: boolean }) {
  return (
    <section className="work-on-next" aria-labelledby="work-on-next">
      <div>
        <h2 id="work-on-next">Work on next</h2>
        <p className="lead">{FOCUS_LABEL[work.key]}</p>
        <p className="muted">{work.of === 1 ? 'The top fix in your last speech.' : `The top fix in ${work.count} of your last ${work.of} speeches.`}</p>
      </div>
      <button type="button" className={primary ? 'btn btn-primary' : 'btn'} onClick={onPractise}>
        Practise now
      </button>
    </section>
  );
}
