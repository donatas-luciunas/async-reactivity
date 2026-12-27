import Dependency from "./dependency.js";
import defaultIsEqual from "./defaultIsEqual.js";
import { Dependent } from "./index.js";

export default class Ref<T> implements Dependency<T> {
    #isEqual: typeof defaultIsEqual<T>;
    #dependents = new Set<Dependent>();
    #value?: T;

    constructor(value: T, isEqual = defaultIsEqual<T>) {
        this.#value = value;
        this.#isEqual = isEqual;
    }

    protected get dependents() {
        return this.#dependents;
    }

    protected get _value(): T | undefined {
        return this.#value;
    }

    protected set _value(value: T | undefined) {
        this.#value = value;
    }

    public set value(value: T) {
        const oldValue = this.#value!;
        this.#value = value;
        if (this.#dependents.size > 0 && !this.#isEqual(value, oldValue)) {
            this.invalidate();
        }
    }

    public get value(): T {
        return this.#value!;
    }

    public addDependent(dependent: Dependent) {
        this.#dependents.add(dependent);
    }

    public removeDependent(dependent: Dependent) {
        this.#dependents.delete(dependent);
    }

    public invalidate(): void {
        for (const dependent of this.#dependents) {
            dependent.hardInvalidate(this);
        }
    }
}