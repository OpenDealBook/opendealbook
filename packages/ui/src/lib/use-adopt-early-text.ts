import * as React from 'react';

// React keeps text entered before hydration in the DOM but not in state, so the
// next render erases it. A textarea with a saved value is not covered: React
// resets it while hydrating. Delete this once stable React ships
// queueChangeEvent.
export function useAdoptEarlyText<
  Field extends HTMLInputElement | HTMLTextAreaElement,
>({
  ref,
  value,
  onChange,
}: Pick<React.ComponentProps<'input'>, 'value'> & {
  ref?: React.Ref<Field>;
  onChange?: React.ChangeEventHandler<Field>;
}) {
  const element = React.useRef<Field>(null);
  React.useImperativeHandle(ref, () => element.current!, []);

  const adopt = React.useEffectEvent(() => {
    if (value == null) return;

    const target = element.current!;
    // The browser normalizes some values (line breaks, dates), so compare with
    // what this field shows for `value`, not with `value` itself.
    const rendered = target.cloneNode() as Field;
    rendered.value = String(value);

    if (target.value !== rendered.value) {
      // React ignores a dispatched event here: hydration already recorded this
      // text as the field's last known value.
      onChange?.({
        target,
        currentTarget: target,
      } as React.ChangeEvent<Field>);
    }
  });

  React.useEffect(() => adopt(), []);

  return element;
}
