import 'mocha';
import assert from 'assert';
import { AsyncListener, Computed, Effect, Listener, Ref, Watcher } from './index.js';

// Own properties are reachable by remote clients of async-reactivity-net, so instances must not have any.
const assertNoOwnKeys = (instance: object) => assert.deepStrictEqual(Reflect.ownKeys(instance), []);

const wait = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

describe('own keys', function () {
    it('Ref', async function () {
        const ref = new Ref(1);
        assertNoOwnKeys(ref);

        const watcher = new Watcher(ref, () => { });
        assert.strictEqual(ref.value, 1);
        assertNoOwnKeys(ref);

        ref.value = 2;
        await wait();
        assert.strictEqual(ref.value, 2);
        assertNoOwnKeys(ref);

        watcher.dispose();
        assertNoOwnKeys(ref);
    });

    it('Listener', async function () {
        const listener = new Listener(1, () => { }, () => { });
        assertNoOwnKeys(listener);

        const watcher = new Watcher(listener, () => { });
        assert.strictEqual(listener.value, 1);
        assertNoOwnKeys(listener);

        listener.value = 2;
        await wait();
        assert.strictEqual(listener.value, 2);
        assertNoOwnKeys(listener);

        watcher.dispose();
        await wait();
        assertNoOwnKeys(listener);
    });

    it('AsyncListener', async function () {
        const listener = new AsyncListener<number>(() => { }, () => { });
        assertNoOwnKeys(listener);

        const initial = listener.value;
        const watcher = new Watcher(listener, () => { });
        assertNoOwnKeys(listener);

        // first value resolves the initial promise, second one replaces it
        listener.value = Promise.resolve(1);
        assert.strictEqual(await initial, 1);
        assertNoOwnKeys(listener);

        listener.value = Promise.resolve(2);
        await wait();
        assert.strictEqual(await listener.value, 2);
        assertNoOwnKeys(listener);

        watcher.dispose();
        await wait();
        assertNoOwnKeys(listener);
    });

    it('Effect', async function () {
        const ref = new Ref(1);
        let runs = 0;
        const effect = new Effect(async (value) => {
            value(ref);
            runs++;
            await wait();
        });
        assertNoOwnKeys(effect);    // still running

        await wait(5);
        assertNoOwnKeys(effect);

        ref.value = 2;
        await wait(5);
        assert.strictEqual(runs, 2);
        assertNoOwnKeys(effect);

        effect.dispose();
        assertNoOwnKeys(effect);
    });

    it('Watcher', async function () {
        const ref = new Ref(1);
        let changes = 0;
        const watcher = new Watcher(ref, () => { changes++; });
        assertNoOwnKeys(watcher);

        ref.value = 2;
        await wait();
        assert.strictEqual(changes, 2);
        assertNoOwnKeys(watcher);

        watcher.dispose();
        assertNoOwnKeys(watcher);
    });

    for (const timeToLive of [undefined, 0]) {
        const suffix = timeToLive === undefined ? '' : ' with timeToLive';

        it(`Computed${suffix}`, async function () {
            const ref = new Ref(1);
            const computed = new Computed(value => value(ref) + 1, undefined, timeToLive);
            assertNoOwnKeys(computed);

            const watcher = new Watcher(computed, () => { });
            assert.strictEqual(computed.value, 2);
            assertNoOwnKeys(computed);

            ref.value = 2;
            await wait();
            assert.strictEqual(computed.value, 3);
            assertNoOwnKeys(computed);

            watcher.dispose();
            await wait(10);
            assertNoOwnKeys(computed);

            computed.dispose();
            assertNoOwnKeys(computed);
        });

        it(`async Computed${suffix}`, async function () {
            const ref = new Ref(1);
            const computed = new Computed(async value => {
                await wait();
                return value(ref) + 1;
            }, undefined, timeToLive);
            assertNoOwnKeys(computed);

            const promise = computed.value;
            assertNoOwnKeys(computed);  // still running
            assert.strictEqual(await promise, 2);

            ref.value = 2;
            assert.strictEqual(await computed.value, 3);
            assertNoOwnKeys(computed);

            computed.dispose();
            assertNoOwnKeys(computed);
        });
    }

    it('value accessors stay on prototypes', function () {
        for (const { prototype } of [Ref, Computed]) {
            assert.strictEqual(typeof Object.getOwnPropertyDescriptor(prototype, 'value')?.get, 'function');
        }
    });
});
