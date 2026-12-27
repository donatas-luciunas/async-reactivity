import Dependency from "./dependency.js";
import Dependent from "./dependent.js";
import defaultIsEqual from "./defaultIsEqual.js";
import { Deferrer } from "./deferrer.js";
import { debounce } from 'lodash-es';
import Effect, { EffectState, NotModifiedSymbol } from "./effect.js";

export declare type TrackValue = (<T>(dependency: Dependency<T>) => T) & (<T>(dependency: Dependency<T> | undefined) => T | undefined);
export declare type ComputeFunc<T> = (value: TrackValue, previousValue: T | undefined, abortSignal: AbortSignal) => T;
export declare type ComputeFuncScoped<T1, T2> = (value: TrackValue, scope: T1, previousValue: T2 | undefined, abortSignal: AbortSignal) => T2;

class CircularDependencyError extends Error { }

export default class Computed<T> extends Effect implements Dependent, Dependency<T> {
    #oldValue?: T;
    #value?: T;
    #error?: { reason: unknown };   // set when the last computation threw, #value is then the last successful one
    #isEqual: typeof defaultIsEqual<T>;
    #dependents = new Set<Dependent>();
    #awaitingDependents = new Set<Dependent>();    // soft invalidated and have not read the value since
    #deferrer?: Deferrer;

    constructor(getter: ComputeFunc<T>, isEqual = defaultIsEqual<T>, timeToLive?: number) {

        super(((value, _firstRun, abortSignal) => {
            return getter(value, this.#oldValue, abortSignal);
        }), true);

        this.#isEqual = isEqual;

        if (timeToLive !== undefined) {
            this.#deferrer = new Deferrer(debounce(() => {
                if (this.#dependents.size === 0) {
                    this.reset();
                }
            }, timeToLive));
        }
    }

    private get _value(): T | undefined {
        return this.#value;
    }

    public get value(): T {
        if (this.state === EffectState.Initial || this.state === EffectState.Stale) {
            const oldError = this.#error;
            this.#oldValue = this.#value!;
            let newValue: T;
            try {
                newValue = this.run() as T;
            } catch (reason) {
                this.#oldValue = undefined;
                if ((this.state as EffectState) === EffectState.Fresh) {    // not disposed
                    this.#error = { reason };
                }
                // error always counts as modified
                this.hardInvalidateDependents();
                throw reason;
            }
            if (newValue instanceof Promise) {
                // if invalidated again before the result is processed, it says nothing about the latest value
                const reportFresh = () => {
                    if (this.#value === value && this.state === EffectState.Fresh) {
                        this.reportFreshToDependents();
                    }
                };
                const value: unknown = Promise.allSettled([newValue, oldError ? Promise.reject(oldError.reason) : this.#oldValue])
                    .then(([newValueResult, oldValueResult]) => {
                        const newValue = newValueResult.status === 'fulfilled' ? newValueResult.value : newValueResult.reason;
                        const oldValue = oldValueResult.status === 'fulfilled' ? oldValueResult.value : oldValueResult.reason;
                        if (newValue === NotModifiedSymbol) {
                            reportFresh();
                            return oldValueResult.status === 'fulfilled' ? oldValue : Promise.reject(oldValue);
                        }
                        if (!oldError && this.#dependents.size > 0 && newValueResult.status === oldValueResult.status && this.#isEqual(newValue, oldValue)) {
                            reportFresh();
                        } else {
                            this.hardInvalidateDependents();
                        }
                        if (this.state === EffectState.Fresh) {
                            this.#oldValue = undefined;
                        }
                        return newValueResult.status === 'fulfilled' ? newValue : Promise.reject(newValue);
                    });
                this.#value = value as T;
                this.#error = undefined;
            } else {
                if (newValue === NotModifiedSymbol) {
                    this.reportFreshToDependents();
                } else {
                    this.#value = newValue;
                    this.#error = undefined;
                    if (!oldError && this.#dependents.size > 0 && this.#isEqual(newValue, this.#oldValue)) {
                        this.reportFreshToDependents();
                    } else {
                        this.hardInvalidateDependents();
                    }
                }
                this.#oldValue = undefined;
            }
        }

        // while running, the error is outdated
        if (this.#error && this.state !== EffectState.Running) {
            throw this.#error.reason;
        }
        return this.#value!;
    }

    private softInvalidateDependents() {
        if (this.state === EffectState.Fresh) {
            this.state = EffectState.Stale;
            for (const dependent of this.#dependents) {
                this.#awaitingDependents.add(dependent);
                dependent.softInvalidate(this);
            }
        }
    }

    private hardInvalidateDependents() {
        for (const dependent of this.#awaitingDependents) {
            this.#awaitingDependents.delete(dependent);
            dependent.hardInvalidate(this);
        }
    }

    private reportFreshToDependents() {
        for (const dependent of this.#awaitingDependents) {
            this.#awaitingDependents.delete(dependent);
            dependent.reportFresh(this);
        }
    }

    public addDependent(dependent: Dependent) {
        if (this.dependencies.has(dependent as any)) {
            throw new CircularDependencyError();
        }
        this.#dependents.add(dependent);
        this.#awaitingDependents.delete(dependent);    // about to read the latest value
    }

    public removeDependent(dependent: Dependent, promise = Promise.resolve()): void {
        this.#dependents.delete(dependent);
        this.#awaitingDependents.delete(dependent);
        this.#deferrer?.finally(promise);
    }

    public softInvalidate(dependency?: Dependency<unknown>) {
        // makes this stale first, so that super does not schedule a run (computed is lazy)
        this.softInvalidateDependents();
        super.softInvalidate(dependency);
    }

    public hardInvalidate(dependency?: Dependency<unknown>) {
        // makes this stale first, so that super does not schedule a run (computed is lazy)
        // dependents have to run only if the new value is different
        this.softInvalidateDependents();
        super.hardInvalidate(dependency);
    }

    public reset() {
        this.#value = undefined;
        this.#error = undefined;
        super.dispose();
    }

    public dispose() {
        this.reset();
    }
}