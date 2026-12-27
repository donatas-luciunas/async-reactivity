import * as assert from 'assert';
import 'mocha';
import { Computed, Dependency, Dependent, Effect, Ref } from './index.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const createDependent = () => {
    const signals: string[] = [];
    const dependent: Dependent = {
        softInvalidate: () => { signals.push('soft'); },
        hardInvalidate: () => { signals.push('hard'); },
        reportFresh: () => { signals.push('fresh'); },
        dispose: () => { }
    };
    const read = <T>(dependency: Dependency<T>) => {
        dependency.addDependent(dependent);
        return dependency.value;
    };
    return { signals, read };
};

describe('invalidate', function () {
    describe('signals', function () {
        it('ref hard invalidates', function () {
            const a = new Ref(1);
            const { signals, read } = createDependent();
            read(a);
            a.value = 2;
            assert.deepStrictEqual(signals, ['hard']);
        });

        it('computed hard invalidates when the value is modified', function () {
            const a = new Ref(1);
            const b = new Computed(value => value(a) * 2);
            const { signals, read } = createDependent();
            read(b);
            assert.deepStrictEqual(signals, []);
            a.value = 2;
            assert.deepStrictEqual(signals, ['soft']);
            b.value;
            assert.deepStrictEqual(signals, ['soft', 'hard']);
        });

        it('computed reports fresh when the value is equal', function () {
            const a = new Ref(1);
            const b = new Computed(value => value(a) > 0);
            const { signals, read } = createDependent();
            read(b);
            a.value = 2;
            b.value;
            assert.deepStrictEqual(signals, ['soft', 'fresh']);
        });

        it('computed hard invalidates when it throws and when it recovers', function () {
            const a = new Ref(1);
            const b = new Computed(value => {
                if (value(a) === 2) {
                    throw new Error('bad');
                }
                return 1;
            });
            const { signals, read } = createDependent();
            read(b);
            a.value = 2;
            assert.throws(() => b.value, /bad/);
            assert.deepStrictEqual(signals, ['soft', 'hard']);
            assert.throws(() => read(b), /bad/);
            a.value = 3;
            assert.strictEqual(b.value, 1);
            assert.deepStrictEqual(signals, ['soft', 'hard', 'soft', 'hard']);
        });

        it('async computed does not signal a dependent that has read the pending value', async function () {
            const a = new Ref(1);
            const b = new Computed(async value => value(a) * 2);
            const { signals, read } = createDependent();
            await read(b);
            a.value = 2;
            await read(b);
            assert.deepStrictEqual(signals, ['soft']);
        });
    });

    it('effect runs once when it reads a computed for the first time', async function () {
        const a = new Ref(1);
        const b = new Computed(value => value(a) * 2);
        let runs = 0;
        new Effect(value => {
            runs++;
            value(b);
        });
        await delay(5);
        assert.strictEqual(runs, 1);
        a.value = 2;
        await delay(5);
        assert.strictEqual(runs, 2);
    });

    it('effect does not run again when an async computed settles after it was read', async function () {
        const a = new Ref(1);
        const b = new Computed(async value => {
            const v = value(a);
            await delay(5);
            return v;
        });
        let runs = 0;
        new Effect(value => {
            runs++;
            value(b);
        });
        await delay(20);
        assert.strictEqual(runs, 1);
        a.value = 2;
        await delay(40);
        assert.strictEqual(runs, 2);
    });

    it('hardInvalidate runs the effect again', async function () {
        for (const dependency of [undefined, new Ref(1)]) {
            const firstRuns: boolean[] = [];
            const effect = new Effect((value, firstRun) => {
                firstRuns.push(firstRun);
                value(dependency);
            });
            effect.hardInvalidate();
            await delay(5);
            assert.deepStrictEqual(firstRuns, [true, false]);
        }
    });

    it('softInvalidate does not run the effect when dependencies are fresh', async function () {
        const a = new Ref(1);
        let runs = 0;
        const effect = new Effect(value => {
            runs++;
            value(a);
        });
        effect.softInvalidate();
        await delay(5);
        assert.strictEqual(runs, 1);
    });

    it('hardInvalidate while revalidating computes again', async function () {
        const a = new Ref(1);
        const b = new Computed(async value => {
            const v = value(a);
            await delay(5);
            return v > 0;
        });
        let runs = 0;
        const c = new Computed(async value => {
            runs++;
            return value(b);
        });
        await c.value;
        a.value = 2;
        const result = c.value;     // waits for b, which turns out to be equal
        c.hardInvalidate();
        assert.strictEqual(await result, true);
        assert.strictEqual(runs, 2);
    });
});
