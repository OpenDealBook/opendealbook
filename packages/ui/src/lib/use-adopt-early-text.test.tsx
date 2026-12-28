import { act, createRef, type ReactNode } from 'react';

import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Input } from '../components/input';
import { Textarea } from '../components/textarea';

describe('Input and Textarea', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function hydrateWith(ui: ReactNode, typed?: string) {
    container.innerHTML = renderToString(ui);
    const input = container.querySelector('input')!;

    if (typed !== undefined) {
      input.value = typed;
    }

    act(() => {
      root = hydrateRoot(container, ui);
    });

    return input;
  }

  it.each([
    [
      'a value the field cannot show',
      <Input key={'date'} type={'date'} value={'soon'} />,
    ],
    ['Windows line breaks', <Textarea key={'lines'} value={'One\r\nTwo'} />],
  ])(
    'reports no change when a field mounts in the browser with %s',
    (_, ui) => {
      const onChange = vi.fn();
      root = createRoot(container);

      act(() => root.render(<ui.type {...ui.props} onChange={onChange} />));

      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it('reports no change when nobody typed before hydration', () => {
    const onChange = vi.fn();

    hydrateWith(<Input value={'Acme'} onChange={onChange} />);

    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves an uncontrolled field to the browser', () => {
    const onChange = vi.fn();

    const input = hydrateWith(
      <Input defaultValue={'Acme'} onChange={onChange} />,
      'Initech',
    );

    expect(input.value).toBe('Initech');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports text typed before hydration to a handler that reads currentTarget', () => {
    const reported: string[] = [];

    hydrateWith(
      <Input
        value={''}
        onChange={(event) => reported.push(event.currentTarget.value)}
      />,
      'Acme',
    );

    expect(reported).toEqual(['Acme']);
  });

  it('does not crash when the browser restored an older value into a read-only field', () => {
    expect(() =>
      hydrateWith(<Input value={'new-link'} readOnly />, 'old-link'),
    ).not.toThrow();
  });

  it('hands the element to an object ref and to a function ref', () => {
    const input = createRef<HTMLInputElement>();
    const textarea = vi.fn();
    root = createRoot(container);

    act(() =>
      root.render(
        <>
          <Input ref={input} />
          <Textarea ref={textarea} />
        </>,
      ),
    );

    expect(input.current).toBe(container.querySelector('input'));
    expect(textarea).toHaveBeenCalledWith(container.querySelector('textarea'));
  });
});
