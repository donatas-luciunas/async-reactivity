import 'mocha';
import assert from 'assert';
import { Computed, Effect, Ref } from './index.js';

describe('computed', function () {

    describe('sync', function () {

        it('lazy compute', function () {
            let gate = false;
            const a = new Computed(() => {
                gate = true;
                return 5;
            });

            assert.strictEqual(gate, false);
            assert.strictEqual(a.value, 5);
            assert.strictEqual(gate, true);
        });

        it('cache', function () {
            let gate = false;
            const a = new Computed(() => {
                gate = true;
                return 5;
            });

            assert.strictEqual(a.value, 5);

            gate = false;
            assert.strictEqual(a.value, 5);
            assert.strictEqual(gate, false);
        });

        it('invalidate dependents', function () {
            const a = new Ref(5);
            const b = new Computed((value) => {
                return value(a) + 4;
            });
            assert.strictEqual(b.value, 9);
            a.value = 6;
            assert.strictEqual(b.value, 10);
        });

        it('dependents up-to-date', function () {
            const a = new Ref(5);
            const b = new Ref(10);
            let gate;
            const c = new Computed((value) => {
                gate = true;
                return value(a) < 10 ? value(b) : 0;
            });
            assert.strictEqual(c.value, 10);
            a.value = 15;
            assert.strictEqual(c.value, 0);
            b.value = 15;
            gate = false;
            assert.strictEqual(c.value, 0);
            assert.strictEqual(gate, false);
        });

        it('detect circular dependency', function () {
            // @ts-expect-error
            const a = new Computed((value) => {
                return value(b);
            });
            // @ts-expect-error
            const b = new Computed((value) => {
                return value(a);
            });
            assert.throws(() => a.value);
        });

        xit('detect circular deeper dependency', function () {
            // do not support for better performance
            assert.fail('not implemented');
        });

        it('throw error', function () {
            const a = new Computed(() => {
                throw new Error();
            });
            assert.throws(() => a.value);
        });

        it('recompute after error', function () {
            const a = new Ref(5);
            const b = new Computed((value) => {
                if (value(a) === 5) {
                    throw new Error();
                }
                return value(a);
            });

            assert.throws(() => b.value);
            a.value = 6;
            assert.strictEqual(b.value, 6);
        });

        it('ignore same ref value', function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed((value) => {
                gate++;
                return value(a);
            });

            assert.strictEqual(b.value, 5);

            a.value = 5;
            assert.strictEqual(b.value, 5);
            assert.strictEqual(gate, 1);
        });

        it('ignore same computed value', function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed((value) => {
                return value(a) % 2;
            });
            const c = new Computed((value) => {
                gate++;
                return value(b) + 5;
            });

            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 1);

            a.value = 7;
            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 1);
        });

        it('ignore same computed values', function () {
            let gate = 0;
            const a = new Ref(5);
            const b1 = new Computed((value) => {
                return value(a) % 2;
            });
            const b2 = new Computed(() => 5);
            const c = new Computed((value) => {
                gate++;
                return value(b1) + value(b2);
            });

            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 1);

            a.value = 7;
            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 1);
        });

        it('ignore fresh dependencies', function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed((value) => {
                return value(a) % 2 + 5;
            });
            const c = new Computed((value) => value(b));
            const d = new Computed((value) => {
                gate++;
                return value(c);
            });

            assert.strictEqual(d.value, 6);
            assert.strictEqual(gate, 1);

            a.value = 7;
            assert.strictEqual(d.value, 6);
            assert.strictEqual(gate, 1);
        });

        it('compute when forced', function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed((value) => {
                return value(a) % 2;
            });
            const c = new Computed((value) => {
                gate++;
                return value(b) + 5;
            });

            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 1);

            c.hardInvalidate();
            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 2);
        });

        it('compute and abort', function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed(() => {
                a.value = 6;
                return 6;
            });
            const c = new Computed((value, _previousValue, abortSignal) => {
                const result = value(a);
                value(b);
                if (abortSignal.aborted) {
                    gate++;
                    throw new Error();
                }
                return result;
            });

            assert.strictEqual(c.value, 6);
            assert.strictEqual(gate, 1);
        });

        it('isEqual', function () {
            const a = new Ref(1);
            let isEqual = false;
            const b = new Computed((value) => value(a), () => isEqual);
            const c = new Computed(value => value(b));

            assert.strictEqual(c.value, 1);
            isEqual = true;
            a.value = 2;

            assert.strictEqual(c.value, 1);
        });

        it('should not call isEqual when there are no dependents (optimization)', function () {
            const a = new Computed(() => 5, () => assert.fail());

            assert.strictEqual(a.value, 5);
        });

        describe('cached error', function () {
            // throws while the ref is true
            const setup = (initial = false) => {
                const t = new Ref(initial);
                const counter = { runs: 0 };
                const bad = new Computed(value => {
                    counter.runs++;
                    if (value(t)) {
                        throw new Error('bad');
                    }
                    return 1;
                });
                return { t, bad, counter };
            };
            const getError = (computed: { value: unknown }) => {
                try {
                    computed.value;
                } catch (err) {
                    return err;
                }
                assert.fail('did not throw');
            };

            it('repeated reads throw the same error without computing', function () {
                const { t, bad, counter } = setup();
                assert.strictEqual(bad.value, 1);
                t.value = true;
                counter.runs = 0;
                const error = getError(bad);
                assert.match(String(error), /bad/);
                assert.strictEqual(getError(bad), error);
                assert.strictEqual(getError(bad), error);
                assert.strictEqual(counter.runs, 1);
            });

            it('first computation throws', function () {
                const { bad, counter } = setup(true);
                const error = getError(bad);
                assert.strictEqual(getError(bad), error);
                assert.strictEqual(counter.runs, 1);
            });

            it('falsy error', function () {
                const a = new Computed(() => { throw undefined; });
                assert.strictEqual(getError(a), undefined);
                assert.strictEqual(getError(a), undefined);
            });

            it('recovers after dependency changes', function () {
                const a = new Ref(1);
                const b = new Computed(value => {
                    if (value(a) === 2) {
                        throw new Error('bad');
                    }
                    return value(a);
                });
                for (const next of [1, 3]) {
                    a.value = 2;
                    assert.throws(() => b.value, /bad/);
                    assert.throws(() => b.value, /bad/);
                    a.value = next;
                    assert.strictEqual(b.value, next);
                    assert.strictEqual(b.value, next);
                }
            });

            it('dependent computed throws and recovers', function () {
                const { t, bad } = setup();
                let runs = 0;
                const c = new Computed(value => {
                    runs++;
                    return value(bad) + 1;
                });
                assert.strictEqual(c.value, 2);
                for (let i = 0; i < 2; i++) {
                    t.value = true;
                    runs = 0;
                    const error = getError(c);
                    assert.strictEqual(getError(c), error);
                    assert.strictEqual(getError(bad), error);
                    assert.strictEqual(runs, 1);
                    t.value = false;
                    assert.strictEqual(c.value, 2);
                    assert.strictEqual(c.value, 2);
                }
            });

            it('is kept when dependencies turn out to be not modified', function () {
                const a = new Ref(1);
                const odd = new Computed(value => value(a) % 2);
                let runs = 0;
                const b = new Computed(value => {
                    runs++;
                    value(odd);
                    throw new Error('bad');
                });
                const error = getError(b);
                a.value = 3;
                assert.strictEqual(getError(b), error);
                assert.strictEqual(runs, 1);
            });

            it('is kept when async dependencies turn out to be not modified', async function () {
                const a = new Ref(1);
                const odd = new Computed(async value => value(a) % 2);
                const b = new Computed((value): unknown => {
                    value(odd);
                    throw new Error('bad');
                });
                const error = getError(b);
                await odd.value;
                a.value = 3;
                // revalidation is async, so the error is too
                await assert.rejects(async () => await b.value, err => err === error);
            });

            it('hardInvalidate and reset clear it', function () {
                let fail = true;
                const a = new Computed(() => {
                    if (fail) {
                        throw new Error('bad');
                    }
                    return 1;
                });
                for (const clear of [() => a.hardInvalidate(), () => a.reset()]) {
                    fail = true;
                    a.reset();
                    assert.throws(() => a.value, /bad/);
                    fail = false;
                    assert.throws(() => a.value, /bad/);
                    clear();
                    assert.strictEqual(a.value, 1);
                }
            });

            it('effect that catches it runs on error and after recovery', async function () {
                const { t, bad } = setup();
                const log: unknown[] = [];
                const effect = new Effect(value => {
                    try {
                        log.push(value(bad));
                    } catch (err) {
                        log.push((err as Error).message);
                    }
                });
                for (const next of [true, false, true, false]) {
                    t.value = next;
                    await new Promise(resolve => setTimeout(resolve));
                }
                assert.deepStrictEqual(log, [1, 'bad', 1, 'bad', 1]);
                effect.dispose();
            });
        });
    });

    describe('async', function () {

        it('repeated reads keep rejecting', async function () {
            const a = new Ref(false);
            let runs = 0;
            const b = new Computed(async value => {
                runs++;
                if (value(a)) {
                    throw new Error('bad');
                }
                return 1;
            });
            assert.strictEqual(await b.value, 1);
            a.value = true;
            runs = 0;
            await assert.rejects(b.value, /bad/);
            await assert.rejects(b.value, /bad/);
            assert.strictEqual(runs, 1);
            a.value = false;
            assert.strictEqual(await b.value, 1);
        });

        it('getter', async function () {
            const a = new Computed(async () => {
                await new Promise(resolve => setTimeout(resolve));
                return 5;
            });
            assert.strictEqual(await a.value, 5);
        });

        it('tracks async dependencies', async function () {
            const a = new Ref(5);
            const b = new Computed(async (value) => {
                await new Promise(resolve => setTimeout(resolve));
                return value(a) + 5;
            });
            assert.strictEqual(await b.value, 10);
            a.value = 6;
            assert.strictEqual(await b.value, 11);
        });

        it('get value while computing', async function () {
            const a = new Computed(async () => {
                await new Promise(resolve => setTimeout(resolve));
                return 5;
            });

            a.value;
            assert.strictEqual(await a.value, 5);
        });

        it('recompute after error', async function () {
            const a = new Ref(5);
            const b = new Computed(async (value) => {
                if (value(a) === 5) {
                    throw new Error();
                }
                return value(a);
            });

            try {
                await b.value;
            } catch { }
            a.value = 6;
            console.log('invalidate');
            assert.strictEqual(await b.value, 6);
        });

        it('detect circular dependency', async function () {
            // @ts-expect-error
            const a = new Computed(async (value) => {
                await new Promise(resolve => setTimeout(resolve));
                return value(b);
            });
            // @ts-expect-error
            const b = new Computed(async (value) => {
                await new Promise(resolve => setTimeout(resolve));
                return value(a);
            });

            assert.rejects(async () => await a.value);
        });

        it('dependency changed while computing', async function () {
            const a = new Ref(5);
            const b = new Computed(async (value) => {
                await new Promise(resolve => setTimeout(resolve));
                return value(a) + 5;
            });
            b.value;            // trigger compute
            a.value = 8;
            assert.strictEqual(await b.value, 13);
        });

        it('dependency changed while computing - abortSignal', async function () {
            const a = new Ref(5);
            let gate = 0;
            const b = new Computed(async (value, _previousValue, abortSignal) => {
                const dep = value(a);
                await new Promise(resolve => setTimeout(resolve, 10));
                if (abortSignal.aborted) {
                    throw new Error();
                }
                gate++;
                return dep + 5;
            });
            b.value;            // trigger compute
            a.value = 8;
            await b.value;
            assert.strictEqual(gate, 1);
        });

        it('old dependency changed while computing', async function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed(async (value) => {
                gate++;
                await new Promise(resolve => setTimeout(resolve));
                return value(a) + 2;
            });
            assert.strictEqual(await b.value, 7);
            b.hardInvalidate();
            const promise = b.value;
            a.value = 6;
            assert.strictEqual(await promise, 8);
            assert.strictEqual(gate, 2);
        });

        it('new dependency changed while computing', async function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Ref(10);
            const c = new Computed(async (value) => {
                gate++;
                await new Promise(resolve => setTimeout(resolve, 50));
                let sum = value(a);
                await new Promise(resolve => setTimeout(resolve, 50));
                sum += value(b);
                return sum;
            });
            assert.strictEqual(await c.value, 15);
            c.hardInvalidate();
            const promise = c.value;
            await new Promise(resolve => setTimeout(resolve, 60));
            a.value = 10;
            assert.strictEqual(await promise, 20);
            assert.strictEqual(gate, 3);
        });

        it('fallback to primitive while computing', async function () {
            const a = new Ref(5);
            const b = new Ref(10);
            const c = new Computed(async (value) => {
                if (value(a) < 10) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    return value(b) + 5;
                }
                return 2;
            });
            const promise = c.value;
            await new Promise(resolve => setTimeout(resolve, 20));
            a.value = 10;
            assert.strictEqual(await promise, 2);
        });

        it('throw error', async function () {
            const a = new Computed(async () => {
                await new Promise(resolve => setTimeout(resolve));
                throw new Error();
            });
            assert.rejects(() => a.value);
        });

        it('compute and abort when forced', async function () {
            let gate = 0;
            const b = new Computed(async (_value, _previousValue, abortSignal) => {
                await new Promise(resolve => setTimeout(resolve, 10));
                if (abortSignal.aborted) {
                    gate++;
                    throw new Error();
                }
                return 5;
            });

            const v = b.value;
            await new Promise(resolve => setTimeout(resolve, 5));
            b.hardInvalidate();
            assert.strictEqual(await v, 5);
            assert.strictEqual(gate, 1);
        });

        it('ignore same computed values', async function () {
            let gate = 0;
            const a = new Ref(5);
            const b1 = new Computed(async (value) => {
                return value(a) % 2;
            });
            const b2 = new Computed(async () => 5);
            const c = new Computed(async (value) => {
                gate++;
                return await value(b1) + await value(b2);
            });

            assert.strictEqual(await c.value, 6);
            assert.strictEqual(gate, 1);

            a.value = 7;
            assert.strictEqual(await c.value, 6);
            assert.strictEqual(gate, 1);
        });

        it('ignore fresh dependencies', async function () {
            let gate = 0;
            const a = new Ref(5);
            const b = new Computed(async (value) => {
                return value(a) % 2 + 5;
            });
            const c = new Computed(async (value) => await value(b));
            const d = new Computed(async (value) => {
                gate++;
                return await value(c);
            });

            assert.strictEqual(await d.value, 6);
            assert.strictEqual(gate, 1);

            a.value = 7;
            assert.strictEqual(await d.value, 6);
            assert.strictEqual(gate, 1);
        });

        it('reset computed', async function () {
            const a = new Ref(5);
            let gate = 0;
            const b = new Computed(value => {
                gate++;
                return value(a) + 2;
            });
            b.value;
            assert.strictEqual(gate, 1);
            b.reset();
            b.value;
            assert.strictEqual(gate, 2);
        });

        it('auto reset', async function () {
            const a = new Computed(() => true, undefined, 0);
            const b = new Computed(value => value(a));

            assert.strictEqual(b.value, true);

            b.dispose();

            await new Promise(resolve => setTimeout(resolve, 10));

            // @ts-expect-error
            assert.strictEqual(a._value, undefined);
        });
    });
});