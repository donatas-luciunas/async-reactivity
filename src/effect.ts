import Dependency from "./dependency.js";
import Dependent from "./dependent.js";

export declare type TrackValue = (<T>(dependency: Dependency<T>) => T) & (<T>(dependency: Dependency<T> | undefined) => T | undefined);
export declare type EffectFunc = (value: TrackValue, firstRun: boolean, abortSignal: AbortSignal) => unknown | Promise<unknown>;

export enum EffectState {
    Initial,
    Running,
    Fresh,      // has run (even if it threw) with the latest dependencies
    Stale,      // dependencies might be modified, has to revalidate
};

export const NotModifiedSymbol = Symbol('notModified');

enum DependencyState {
    Fresh,          // effect has read the latest value
    Stale,          // value might differ from the one the effect has read
    Modified,       // value differs from the one the effect has read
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
        this.#dependencies.set(dependency, DependencyState.Fresh);
        dependency.addDependent(this);
        return dependency.value;
    }

    #trackDependency = this.innerTrackDependency.bind(this) as TrackValue;

    run() {
        let firstRun = this.#state === EffectState.Initial;
        let shouldRevalidate = this.#state === EffectState.Stale;

        this.#state = EffectState.Running;

        const run = this.#currentRun = Symbol();
        // once disposed (or replaced by a new run) this run must not change state or track dependencies
        const isObsolete = () => this.#currentRun !== run;
        const trackDependency = ((dependency?: Dependency<unknown>) =>
            isObsolete() ? dependency?.value : this.#trackDependency(dependency)) as TrackValue;

        const getResult = (): unknown | Promise<unknown> => {
            if (shouldRevalidate) {
                const abortHandler = this.#abortHandler = createAbortHandler();

                const completeRevalidation = (notModified: boolean) => {
                    if (abortHandler.aborted && !isObsolete()) {
                        // invalidated while revalidating, revalidate again with the latest values
                        return getResult();
                    }
                    if (notModified && !isObsolete()) {
                        this.#state = EffectState.Fresh;
                        this.#abortHandler = undefined;
                        return NotModifiedSymbol;
                    }
                    shouldRevalidate = false;
                    return getResult();
                };

                const notModifiedMaybePromise = this.revalidateDependencies(abortHandler);
                if (notModifiedMaybePromise instanceof Promise) {
                    return notModifiedMaybePromise.then(completeRevalidation);
                }
                return completeRevalidation(notModifiedMaybePromise);
            }

            if (isObsolete()) {
                resolveRunPromise();
                // computed value might still be awaited
                return this.#computed ? this.#effect(trackDependency, firstRun, new AbortController().signal) : undefined;
            }

            this.clearDependencies(runPromise);
            const abortHandler = this.#abortHandler = createAbortHandler();

            const completeRun = (resolve: boolean, result: unknown, err: unknown, async: boolean) => {
                if (isObsolete()) {
                    resolveRunPromise();
                    // nobody awaits an obsolete effect, its rejection (most likely AbortError) would be unhandled
                    if (resolve || (async && !this.#computed)) {
                        return result;
                    }
                    throw err;
                }

                if (abortHandler.aborted) {
                    firstRun = false;
                    shouldRevalidate = false;
                    if (this.#computed || async) {
                        return getResult();
                    }
                    return Promise.resolve().then(() => getResult());
                }

                this.#state = EffectState.Fresh;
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
                        // computed value might still be awaited, so obsolete run has to provide the actual result
                        .then((result) => completeRun(true, isObsolete() && this.#computed ? resultMaybePromise : result, undefined, true))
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

    private revalidateDependencies(abortHandler: AbortHandler): boolean | Promise<boolean> {
        // nothing to revalidate against
        if (this.#dependencies.size === 0) {
            return false;
        }
        // there is no need to wait for anything else
        for (const state of this.#dependencies.values()) {
            if (state === DependencyState.Modified) {
                return false;
            }
        }

        const isFresh = (dependency: Dependency<unknown>) => this.#dependencies.get(dependency) === DependencyState.Fresh;
        const iterator = this.#dependencies.entries();
        const checkNext = (): boolean | Promise<boolean> => {
            for (const [dependency, state] of iterator) {
                if (state === DependencyState.Fresh) {
                    continue;
                }

                let result: unknown;
                try {
                    result = dependency.value;
                } catch {
                    // counts as modified (unless reported as fresh), the effect function gets the error when it reads the dependency
                }

                // result does not matter, revalidation will be restarted
                if (abortHandler.aborted) {
                    return false;
                }
                // might be reported as fresh synchronously, even if the value is a pending promise
                if (isFresh(dependency)) {
                    continue;
                }
                if (!(result instanceof Promise)) {
                    return false;
                }

                const completeWait = () =>
                    !abortHandler.aborted && isFresh(dependency) && checkNext();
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

    softInvalidate(dependency?: Dependency<unknown>) {
        // once modified, it stays modified until the effect reads it again
        if (dependency && this.#dependencies.get(dependency) !== DependencyState.Modified) {
            this.#dependencies.set(dependency, DependencyState.Stale);
        }
        this.schedule();
    }

    hardInvalidate(dependency?: Dependency<unknown>) {
        for (const modified of dependency ? [dependency] : this.#dependencies.keys()) {
            this.#dependencies.set(modified, DependencyState.Modified);
        }
        this.schedule();
    }

    private schedule() {
        if (this.#state === EffectState.Running && !this.#abortHandler?.aborted) {
            this.#abortHandler?.abort();
        } else if (this.#state === EffectState.Fresh) {
            this.#state = EffectState.Stale;
            Promise.resolve().then(() => {
                // might be disposed or already run in the meantime
                if (this.#state === EffectState.Stale) {
                    return this.run();
                }
            });
        }
    }

    reportFresh(dependency: Dependency<unknown>) {
        // when already modified, the value is equal to one that the effect has not read
        if (this.#dependencies.get(dependency) === DependencyState.Stale) {
            this.#dependencies.set(dependency, DependencyState.Fresh);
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