import { describe, it } from 'mocha';
import assert from 'assert';
import { Computed, Effect, Ref, Watcher } from './index.js';
import Dependency from './dependency.js';

const wait = <T>(ms = 0, value?: T) => new Promise<T>(resolve => setTimeout(resolve, ms, value));
const never = () => new Promise<string>(() => { });
const reject = (message: string) => Promise.reject<string>(new Error(message));

describe('pending dependency', function () {
    const watch = (dependency: Dependency<Promise<string>>) => {
        const log: string[] = [];
        let calls = 0;
        const watcher = new Watcher(dependency, promise => {
            calls++;
            promise.then(value => log.push(value), err => log.push(`rejected ${err.message}`));
        });
        return { log, watcher, calls: () => calls };
    };

    describe('watch ref', function () {
        it('does not wait for the promise', async function () {
            const a = new Ref(Promise.resolve('init'));
            const { log, calls } = watch(a);
            a.value = wait(30, 'slow');
            await wait(5);
            assert.strictEqual(calls(), 2);
            await wait(40);
            assert.deepStrictEqual(log, ['init', 'slow']);
        });

        it('newer value', async function () {
            const a = new Ref(Promise.resolve('init'));
            const { log, calls } = watch(a);
            a.value = wait(30, 'slow');
            await wait(5);
            a.value = Promise.resolve('newer');
            await wait(5);
            assert.strictEqual(calls(), 3);
            assert.deepStrictEqual(log, ['init', 'newer']);
        });

        it('newer value after a promise that never settles', async function () {
            const a = new Ref(Promise.resolve('init'));
            const { log } = watch(a);
            a.value = never();
            await wait(5);
            a.value = Promise.resolve('newer');
            await wait(5);
            assert.deepStrictEqual(log, ['init', 'newer']);
        });

        it('recovers after rejection', async function () {
            const a = new Ref(Promise.resolve('init'));
            const { log } = watch(a);
            await wait();
            a.value = reject('boom');
            await wait(5);
            a.value = Promise.resolve('good');
            await wait(5);
            assert.deepStrictEqual(log, ['init', 'rejected boom', 'good']);
        });
    });

    describe('watch async computed', function () {
        const setup = () => {
            const a = new Ref(Promise.resolve('init'));
            return { a, ...watch(new Computed(async value => await value(a))) };
        };

        it('runs once with the slow value', async function () {
            const { a, log, calls } = setup();
            await wait(5);
            a.value = wait(20, 'slow');
            await wait(40);
            assert.strictEqual(calls(), 2);
            assert.deepStrictEqual(log, ['init', 'slow']);
        });

        it('newer value does not wait for the outdated one', async function () {
            for (const outdated of [wait(100, 'slow'), never()]) {
                const { a, log } = setup();
                await wait(5);
                a.value = outdated;
                await wait(5);
                a.value = Promise.resolve('newer');
                await wait(10);
                assert.deepStrictEqual(log, ['init', 'newer']);
            }
        });

        it('recovers after rejection', async function () {
            const { a, log } = setup();
            await wait(5);
            a.value = reject('boom');
            await wait(5);
            a.value = Promise.resolve('good');
            await wait(5);
            assert.deepStrictEqual(log, ['init', 'rejected boom', 'good']);
        });

        it('does not run when the value is equal', async function () {
            const { a, calls } = setup();
            await wait(5);
            a.value = wait(10, 'init');
            await wait(20);
            assert.strictEqual(calls(), 1);
        });
    });

    it('computed handles rejection of a ref and recovers', async function () {
        const a = new Ref(Promise.resolve('init'));
        const b = new Computed(async value => {
            try {
                return await value(a);
            } catch {
                return 'fallback';
            }
        });
        assert.strictEqual(await b.value, 'init');
        a.value = reject('boom');
        assert.strictEqual(await b.value, 'fallback');
        a.value = Promise.resolve('good');
        assert.strictEqual(await b.value, 'good');
    });

    it('computed recovers after sync dependency throws', function () {
        const a = new Ref(1);
        const b = new Computed(value => {
            if (value(a) === 2) {
                throw new Error('boom');
            }
            return value(a);
        });
        const c = new Computed(value => value(b));
        assert.strictEqual(c.value, 1);
        a.value = 2;
        assert.throws(() => c.value, /boom/);
        a.value = 3;
        assert.strictEqual(c.value, 3);
    });

    it('computed runs when dependency changes twice between reads', function () {
        const a = new Ref(1);
        const b = new Computed(value => value(a) % 10);
        const c = new Computed(value => value(b));
        assert.strictEqual(c.value, 1);
        a.value = 2;
        assert.strictEqual(b.value, 2);
        a.value = 12;
        assert.strictEqual(c.value, 2);
    });

    it('computed stays rejected when dependency rejects with the same error', async function () {
        const error = new Error('boom');
        const a = new Ref(1);
        const b = new Computed(async value => {
            value(a);
            throw error;
        });
        const c = new Computed(async value => await value(b));
        await assert.rejects(c.value, error);
        a.value = 2;
        await assert.rejects(c.value, error);
    });

    describe('already checked dependency is invalidated while checking another one', function () {
        // getter of c changes b, which has already been checked
        const setup = (nextB: number) => {
            const a = new Ref(1);
            const b = new Ref(1);
            const bOdd = new Computed(value => value(b) % 2);
            const c = new Computed(value => {
                if (value(a) > 1) {
                    b.value = nextB;
                }
                return 0;
            });
            return { a, b, bOdd, c };
        };

        for (const [name, nextB, expectedRuns] of [['equal', 5, 1], ['changed', 4, 2]] as const) {
            it(`computed, ${name}`, function () {
                const { a, b, bOdd, c } = setup(nextB);
                let runs = 0;
                const d = new Computed(value => {
                    runs++;
                    return value(bOdd) + value(c);
                });
                assert.strictEqual(d.value, 1);
                b.value = 3;
                a.value = 2;
                assert.strictEqual(d.value, nextB % 2);
                assert.strictEqual(runs, expectedRuns);
            });

            it(`effect, ${name}`, async function () {
                const { a, b, bOdd, c } = setup(nextB);
                const log: number[] = [];
                new Effect(value => {
                    log.push(value(bOdd) + value(c));
                });
                b.value = 3;
                a.value = 2;
                await wait(5);
                assert.strictEqual(log.length, expectedRuns);
                assert.strictEqual(log.at(-1), nextB % 2);
            });
        }
    });

    describe('already checked dependency changes while waiting for another one', function () {
        const setup = () => {
            const a = new Ref(1);
            const b = new Ref('b1');
            const c = new Computed(async value => {
                const result = value(a) % 2;
                await wait(20);
                return result;
            });
            return { a, b, c };
        };

        it('effect', async function () {
            const { a, b, c } = setup();
            const log: string[] = [];
            new Effect(value => {
                log.push(value(b));
                value(c);
            });
            await wait(30);
            a.value = 3;
            await wait(5);
            b.value = 'b2';
            await wait(5);
            assert.deepStrictEqual(log, ['b1', 'b2']);  // does not wait for c
        });

        it('computed', async function () {
            const { a, b, c } = setup();
            const d = new Computed(async value => {
                const result = value(b);
                await value(c);
                return result;
            });
            await d.value;
            a.value = 3;
            const pending = d.value;
            await wait(5);
            b.value = 'b2';
            assert.strictEqual(await pending, 'b2');
            assert.strictEqual(await d.value, 'b2');
        });
    });
});
