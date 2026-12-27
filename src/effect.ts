import Dependency from "./dependency.js";
import Dependent from "./dependent.js";

export declare type TrackValue = (<T>(dependency: Dependency<T>) => T) & (<T>(dependency: Dependency<T> | undefined) => T | undefined);
export declare type EffectFunc = (value: TrackValue, firstRun: boolean, abortSignal: AbortSignal) => unknown | Promise<unknown>;

export enum EffectState {
    Initial,
    Running,
    Waiting,
    Scheduled,
};

export const InSyncSymbol = Symbol('inSync');

enum DependencyState {
    Valid,          // effect has read the latest value
    Invalidated,    // value the effect has read might be out of date
    Expired,        // value the effect has read is out of date
};

interface AbortHandler {
    promise: Promise<void>;
    abort: () => void;
    aborted: boolean;
    controller: AbortController;
}

const createAbortHandler = (): AbortHandler => {
    const handler: AbortHandler = {
        promise: undefined as unknown as Promise<void>,
        abort: () => { },
        aborted: false,
        controller: new AbortController()
    };
    handler.promise = new Promise<void>((resolve) => {
        handler.abort = () => {
            handler.aborted = true;
            handler.controller.abort();
            resolve();
        };
    });
    return handler;
};

export default class Effect implements Dependent {
    #effect: EffectFunc;
    #computed: boolean;
    #state = EffectState.Initial;
    #dependencies = new Map<Dependency<unknown>, DependencyState>();
    #abortHandler?: AbortHandler;
    #currentRun?: symbol;   // replaced by a new run, cleared by dispose

    constructor(effect: EffectFunc, computed = false) {
        this.#effect = effect;
        this.#computed = computed;
        if (!computed) {
            this.run();
        }
    }

    protected get state(): EffectState {
        return this.#state;
    }

    protected set state(state: EffectState) {
        this.#state = state;
    }

    protected get dependencies() {
        return this.#dependencies;
    }

    private innerTrackDependency(this: Effect, dependency?: Dependency<unknown>) {
        if (dependency === undefined) {
            return undefined;
        }
        this.#dependencies.set(dependency, DependencyState.Valid);
        dependency.addDependent(this);
        return dependency.value;
    }

    #trackDependency = this.innerTrackDependency.bind(this) as TrackValue;

    run() {
        let firstRun = this.#state === EffectState.Initial;
        let checkInSync = this.#state === EffectState.Scheduled;

        this.#state = EffectState.Running;

        const run = this.#currentRun = Symbol();
        // once disposed (or replaced by a new run) this run must not change state or track dependencies
        const isStale = () => this.#currentRun !== run;
        const trackDependency = ((dependency?: Dependency<unknown>) =>
            isStale() ? dependency?.value : this.#trackDependency(dependency)) as TrackValue;

        const getResult = (): unknown | Promise<unknown> => {
            if (checkInSync) {
                const abortHandler = this.#abortHandler = createAbortHandler();

                const completeCheck = (inSync: boolean) => {
                    if (abortHandler.aborted && !isStale()) {
                        // invalidated while checking, check again with the latest values
                        return getResult();
                    }
                    if (inSync && !isStale()) {
                        this.#state = EffectState.Waiting;
                        this.#abortHandler = undefined;
                        return InSyncSymbol;
                    }
                    checkInSync = false;
                    return getResult();
                };

                const inSyncMaybePromise = this.dependenciesInSync(abortHandler);
                if (inSyncMaybePromise instanceof Promise) {
                    return inSyncMaybePromise.then(completeCheck);
                }
                return completeCheck(inSyncMaybePromise);
            }

            if (isStale()) {
                resolveRunPromise();
                // computed value might still be awaited
                return this.#computed ? this.#effect(trackDependency, firstRun, new AbortController().signal) : undefined;
            }

            this.clearDependencies(runPromise);
            const abortHandler = this.#abortHandler = createAbortHandler();

            const completeRun = (resolve: boolean, result: unknown, err: unknown, async: boolean) => {
                if (isStale()) {
                    resolveRunPromise();
                    // nobody awaits a stale effect, its rejection (most likely AbortError) would be unhandled
                    if (resolve || (async && !this.#computed)) {
                        return result;
                    }
                    throw err;
                }

                if (abortHandler.aborted) {
                    firstRun = false;
                    checkInSync = false;
                    if (this.#computed || async) {
                        return getResult();
                    }
                    return Promise.resolve().then(() => getResult());
                }

                this.#state = EffectState.Waiting;
                this.#abortHandler = undefined;
                resolveRunPromise();

                if (resolve) {
                    return result;
                } else {
                    throw err;
                }
            };

            try {
                const resultMaybePromise = this.#effect(trackDependency, firstRun, abortHandler.controller.signal);
                if (resultMaybePromise instanceof Promise) {
                    return Promise.race([resultMaybePromise, abortHandler.promise])
                        // computed value might still be awaited, so stale run has to provide the actual result
                        .then((result) => completeRun(true, isStale() && this.#computed ? resultMaybePromise : result, undefined, true))
                        .catch((err) => completeRun(false, undefined, err, true));
                }
                return completeRun(true, resultMaybePromise, undefined, false);
            } catch (err) {
                return completeRun(false, undefined, err, false);
            }
        };

        let resolveRunPromise: Function;
        const runPromise = new Promise<void>(resolve => {
            resolveRunPromise = resolve;
        });
        return getResult();
    }

    private dependenciesInSync(abortHandler: AbortHandler): boolean | Promise<boolean> {
        // only Computed can turn out to be unchanged, there is no need to wait for anything else
        for (const [dependency, state] of this.#dependencies) {
            if (state === DependencyState.Expired || state === DependencyState.Invalidated && !(dependency instanceof Effect)) {
                return false;
            }
        }

        const isValid = (dependency: Dependency<unknown>) => this.#dependencies.get(dependency) === DependencyState.Valid;
        const iterator = this.#dependencies.entries();
        const checkNext = (): boolean | Promise<boolean> => {
            for (const [dependency, state] of iterator) {
                if (state === DependencyState.Valid) {
                    continue;
                }

                let result: unknown;
                try {
                    result = dependency.value;
                } catch (err) {
                    // same as when the effect function throws, later changes must be able to run it again
                    if (this.#currentRun) {    // not disposed
                        this.#state = EffectState.Waiting;
                        this.#abortHandler = undefined;
                    }
                    throw err;
                }

                // result does not matter, check will be restarted
                if (abortHandler.aborted) {
                    return false;
                }
                // might be validated synchronously, even if the value is a pending promise
                if (isValid(dependency)) {
                    continue;
                }
                if (!(result instanceof Promise)) {
                    return false;
                }

                const completeWait = () =>
                    !abortHandler.aborted && isValid(dependency) && checkNext();
                return Promise.race([result, abortHandler.promise]).then(completeWait, completeWait);
            }
            return true;
        };
        return checkNext();
    }

    private clearDependencies(promise?: Promise<void>) {
        for (const dependency of this.#dependencies.keys()) {
            dependency.removeDependent(this, promise);
        }
        this.#dependencies.clear();
    }

    invalidate(dependency?: Dependency<unknown>) {
        // once expired, it stays expired until the effect reads it again
        if (dependency && this.#dependencies.get(dependency) !== DependencyState.Expired) {
            this.#dependencies.set(dependency, DependencyState.Invalidated);
        }

        if (this.#state === EffectState.Running && !this.#abortHandler?.aborted) {
            this.#abortHandler?.abort();
        } else if (this.#state === EffectState.Waiting) {
            this.#state = EffectState.Scheduled;
            Promise.resolve().then(() => {
                // might be disposed or already run in the meantime
                if (this.#state === EffectState.Scheduled) {
                    return this.run();
                }
            });
        }
    }

    validate(dependency: Dependency<unknown>) {
        // when already expired, the value is equal to one that the effect has not read
        if (this.#dependencies.get(dependency) === DependencyState.Invalidated) {
            this.#dependencies.set(dependency, DependencyState.Valid);
        }
    }

    expire(dependency: Dependency<unknown>) {
        // when valid, the effect has already read the new value
        if (this.#dependencies.get(dependency) === DependencyState.Invalidated) {
            this.#dependencies.set(dependency, DependencyState.Expired);
        }
    }

    dispose() {
        this.#currentRun = undefined;
        this.clearDependencies();

        this.#abortHandler?.abort();
        this.#abortHandler = undefined;

        this.#state = EffectState.Initial;
    }

}