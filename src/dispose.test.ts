import 'mocha';
import assert from 'assert';
import { Computed, Effect, Listener, Ref, Watcher } from './index.js';

const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

describe('dispose while running', function () {
    // mocha does not fail tests on these, but Node.js process would crash
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };

    beforeEach(function () {
        unhandled.length = 0;
        process.on('unhandledRejection', onUnhandled);
    });

    afterEach(function () {
        process.off('unhandledRejection', onUnhandled);
        assert.deepStrictEqual(unhandled, []);
    });

    it('async effect is aborted and does not run again', async function () {
        const a = new Ref(1);
        let runs = 0;
        let signal: AbortSignal;
        const effect = new Effect(async (value, _firstRun, abortSignal) => {
            runs++;
            signal = abortSignal;
            value(a);
            await wait(5);
        });

        effect.dispose();
        assert.strictEqual(signal!.aborted, true);

        await wait(15);
        a.value = 2;
        await wait(15);
        assert.strictEqual(runs, 1);
        // @ts-expect-error
        assert.strictEqual(effect.state, 0);
    });

    it('effect rejecting because of abort does not cause unhandled rejection', async function () {
        const effect = new Effect((_value, _firstRun, abortSignal) => new Promise((_resolve, reject) => {
            abortSignal.addEventListener('abort', () => reject(abortSignal.reason));
        }));
        effect.dispose();
        await wait(5);
    });

    it('sync watcher can dispose itself', async function () {
        const a = new Ref(1);
        const values: number[] = [];
        const watcher: Watcher<number> = new Watcher(a, value => {
            values.push(value);
            watcher.dispose();
        }, false);

        a.value = 2;
        await wait();
        a.value = 3;
        await wait();
        assert.deepStrictEqual(values, [2]);
    });

    it('dependencies are not tracked after dispose', async function () {
        let started = 0;
        const listener = new Listener(1, () => { started++; }, () => { });
        let read: number | undefined;
        const effect = new Effect(async value => {
            await wait(5);
            read = value(listener);
        });

        effect.dispose();
        await wait(15);
        assert.strictEqual(read, 1);
        assert.strictEqual(started, 0);
    });

    it('listener is stopped when effect is disposed during rerun', async function () {
        let stopped = 0;
        const listener = new Listener(1, () => { }, () => { stopped++; });
        const effect = new Effect(async value => {
            value(listener);
            await wait(5);
        });
        await wait(10);

        listener.value = 2;
        await wait();
        effect.dispose();
        await wait(15);
        assert.strictEqual(stopped, 1);
    });

    it('effect does not run when disposed while checking dependencies', async function () {
        const a = new Ref(1);
        const b = new Computed(async value => {
            const result = value(a);
            await wait(5);
            return result;
        });
        let runs = 0;
        const effect = new Effect(async value => {
            runs++;
            await value(b);
        });
        await wait(15);

        a.value = 2;
        await wait();
        effect.dispose();
        await wait(20);
        assert.strictEqual(runs, 1);
    });

    it('pending computed value resolves after reset', async function () {
        const computed = new Computed(async () => {
            await wait(5);
            return 5;
        });
        const promise = computed.value;
        computed.reset();
        assert.strictEqual(await promise, 5);
        assert.strictEqual(await computed.value, 5);
    });

    it('pending computed value resolves after reset while checking dependencies', async function () {
        const a = new Ref(1);
        const b = new Computed(async value => {
            const result = value(a);
            await wait(5);
            return result;
        });
        const c = new Computed(async value => await value(b) + 1);
        assert.strictEqual(await c.value, 2);

        a.value = 2;
        const promise = c.value;
        c.reset();
        assert.strictEqual(await promise, 3);
        assert.strictEqual(await c.value, 3);
    });

    it('computed run before reset does not affect the next one', async function () {
        const a = new Ref(1);
        const delays = [5, 15];
        const computed = new Computed(async value => {
            const result = value(a);
            await wait(delays.shift());
            return result;
        });

        const first = computed.value;
        computed.reset();
        a.value = 2;
        const second = computed.value;
        assert.strictEqual(await first, 1);
        // @ts-expect-error
        assert.strictEqual(computed.state, 1);
        assert.strictEqual(await second, 2);

        a.value = 3;
        assert.strictEqual(await computed.value, 3);
    });
});

describe('dispose while scheduled', function () {
    it('effect does not run again', async function () {
        const a = new Ref(1);
        let runs = 0;
        const effect = new Effect(value => {
            value(a);
            runs++;
        });

        a.value = 2;
        effect.dispose();
        await wait();
        assert.strictEqual(runs, 1);

        a.value = 3;
        await wait();
        assert.strictEqual(runs, 1);
    });

    it('watcher is not called and listener is stopped', async function () {
        let started = 0;
        let stopped = 0;
        const listener = new Listener(1, () => { started++; }, () => { stopped++; });
        const values: number[] = [];
        const watcher = new Watcher(listener, value => { values.push(value); });

        listener.value = 2;
        watcher.dispose();
        await wait();
        assert.deepStrictEqual(values, [1]);
        assert.strictEqual(started, 1);
        assert.strictEqual(stopped, 1);
    });

    it('effect runs once when run manually before the scheduled run', async function () {
        const a = new Ref(1);
        const values: number[] = [];
        const effect = new Effect(value => { values.push(value(a)); });

        a.value = 2;
        effect.dispose();
        effect.run();
        await wait();
        assert.deepStrictEqual(values, [1, 2]);

        a.value = 3;
        await wait();
        assert.deepStrictEqual(values, [1, 2, 3]);
    });
});
