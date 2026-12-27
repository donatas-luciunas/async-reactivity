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

export default class Effect implements Dependent {
    #effect: EffectFunc;
    #computed: boolean;
    #state = EffectState.Initial;
    #dependencies = new Map<Dependency<unknown>, boolean>();   // boolean indicates whether effect is in sync with the dependency
    #abortHandler?: { promise: Promise<void>, abort: Function, aborted: boolean, controller: AbortController };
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
        this.#dependencies.set(dependency, true);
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
                const dependenciesInSync = (iterator = this.#dependencies.entries()): boolean | Promise<boolean> => {
                    const next = iterator.next();
                    if (next.done) {
                        return true;
                    }

                    const [d, inSync] = next.value;

                    const completeCheck = () => {
                        if (!this.#dependencies.get(d)) {
                            return false;
                        }
                        return dependenciesInSync(iterator);
                    };

                    if (!inSync) {
                        const result = d.value;
                        if (result instanceof Promise) {
                            return result.then(completeCheck);
                        }
                    }

                    return completeCheck();
                };

                const resultMaybePromise = dependenciesInSync();
                if (resultMaybePromise instanceof Promise) {
                    return resultMaybePromise.then(result => {
                        if (result && !isStale()) {
                            this.#state = EffectState.Waiting;
                            return InSyncSymbol;
                        } else {
                            checkInSync = false;
                            return getResult();
                        }
                    });
                } else if (resultMaybePromise) {
                    this.#state = EffectState.Waiting;
                    return InSyncSymbol;
                }
            }

            if (isStale()) {
                resolveRunPromise();
                // computed value might still be awaited
                return this.#computed ? this.#effect(trackDependency, firstRun, new AbortController().signal) : undefined;
            }

            this.clearDependencies(runPromise);
            const abortHandler = this.#abortHandler = (() => {
                const handler = {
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
            })();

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

    private clearDependencies(promise?: Promise<void>) {
        for (const dependency of this.#dependencies.keys()) {
            dependency.removeDependent(this, promise);
        }
        this.#dependencies.clear();
    }

    invalidate(dependency?: Dependency<unknown>) {
        if (dependency) {
            this.#dependencies.set(dependency, false);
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
        this.#dependencies.set(dependency, true);
    }

    dispose() {
        this.#currentRun = undefined;
        this.clearDependencies();

        this.#abortHandler?.abort();
        this.#abortHandler = undefined;

        this.#state = EffectState.Initial;
    }

}