import Dependency from "./dependency.js";

export default interface Dependent {
    /** dependency might be modified, revalidate before running again */
    softInvalidate(dependency?: Dependency<unknown>): void;
    /** dependency is modified, run again without revalidating */
    hardInvalidate(dependency?: Dependency<unknown>): void;
    /** soft invalidated dependency turned out to be not modified */
    reportFresh(dependency: Dependency<unknown>): void;
    dispose(): void;
}