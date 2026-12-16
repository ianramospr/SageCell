import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runSage, sageLanguages, wrapCode } from '../sage.ts';

test('wraps each language the way SageMathCell does', () => {
  assert.equal(wrapCode('A = matrix([[1,2],[3,4]])\nA.rref()', 'sage'), 'A = matrix([[1,2],[3,4]])\nA.rref()');
  assert.equal(wrapCode('print("hi")', 'python'), `exec("print(\\"hi\\")", {'__name__': '__main__'})`);
  assert.equal(wrapCode('Factorial(5);', 'gap'), 'print(gap.eval("Factorial(5);"))');
  assert.equal(wrapCode('<b>x</b>', 'html'), 'html("<b>x</b>")');
  assert.throws(() => wrapCode('1', 'cobol'));
  assert.equal(sageLanguages.size, 10);
});

// Contacts sagecell.sagemath.org; run with `npm run test:live`.
test('runs Sage, other languages and plots on the public SageMathCell server', { skip: !process.env.SAGECELL_LIVE }, async () => {
  const signal = AbortSignal.timeout(90_000);
  const outputs = await runSage('A = matrix(QQ, [[1,2],[3,4]])\nprint(A.det())\nshow(A)\nplot(sin(x), 0, 3)', 'sage', signal);
  assert.deepEqual(outputs[0], { type: 'stdout', text: '-2\n' });
  assert.equal(outputs[1].type, 'html');
  assert.ok(outputs[2].type === 'image' && outputs[2].src.startsWith('data:image/png;base64,'));
  assert.deepEqual(await runSage('Factorial(5);', 'gap', signal), [{ type: 'stdout', text: '120\n' }]);
  const [error] = await runSage('1/0', 'sage', signal);
  assert.ok(error.type === 'error' && /ZeroDivisionError/.test(error.text));
});
