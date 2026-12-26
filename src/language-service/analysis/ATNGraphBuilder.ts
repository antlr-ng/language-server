/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import {
    ActionTransition, ATNState, IntervalSet, PrecedencePredicateTransition, PredicateTransition, RuleTransition,
    Transition, type IInterpreterData,
} from "antlr4ng";

import type { IATNGraphData, IATNLink, IATNNode, IInterpreterDataSnapshot } from "../api/types.js";
import { AnalysisInterpreter } from "./AnalysisInterpreter.js";
import { printableUnicodePoints } from "./unicode.js";

interface IDeserializedInterpreterData extends IInterpreterData {
    predicates: string[];
}

interface IATNGraphBuildContext {
    data: IDeserializedInterpreterData;
    nodes: IATNNode[];
    stateToIndex: Map<number, number>;
    ruleNodeIndex: number;
}

/** Builds visual ATN graphs for rules from analysis snapshots. */
export class ATNGraphBuilder {
    private static printableChars: IntervalSet | undefined;

    /**
     * Builds the visual ATN graph of a rule from an analysis snapshot.
     *
     * @param lexer The lexer interpreter snapshot, if the grammar has a lexer part.
     * @param parser The parser interpreter snapshot, if the grammar has a parser part.
     * @param rule The rule name.
     *
     * @returns The ATN graph data, or undefined if the rule is not available.
     */
    public static build(lexer: IInterpreterDataSnapshot | undefined,
        parser: IInterpreterDataSnapshot | undefined, rule: string): IATNGraphData | undefined {
        const firstChar = rule.charAt(0);
        const isLexerRule = firstChar === firstChar.toUpperCase();
        const snapshot = isLexerRule ? lexer : parser;
        if (!snapshot) {
            return undefined;
        }

        const data = ATNGraphBuilder.deserializeInterpreterData(snapshot);
        const ruleIndex = data.ruleNames.indexOf(rule);
        if (ruleIndex < 0) {
            return undefined;
        }

        const { atn, vocabulary } = data;
        const startState = atn.ruleToStartState[ruleIndex]!;
        const stopState = atn.ruleToStopState[ruleIndex];

        const seenStates = new Set<ATNState>([startState]);
        const pipeline: ATNState[] = [startState];
        const nodes: IATNNode[] = [];
        const links: IATNLink[] = [];
        const context: IATNGraphBuildContext = {
            data,
            nodes,
            stateToIndex: new Map<number, number>(),
            ruleNodeIndex: -1,
        };

        while (pipeline.length > 0) {
            const state = pipeline.shift()!;

            const sourceIndex = ATNGraphBuilder.ensureATNNode(state.stateNumber, state, context);
            for (const transition of state.transitions) {
                if (state === stopState) {
                    continue;
                }

                const transitsToRule =
                    (transition.target.constructor as typeof ATNState).stateType === ATNState.RULE_START;
                const marker = transition.target.stateNumber * (transitsToRule ? state.stateNumber : 1);
                const targetIndex = ATNGraphBuilder.ensureATNNode(marker, transition.target, context);

                const labels: Array<{ content: string; class?: string; }> = [];
                const link: IATNLink = {
                    source: sourceIndex,
                    target: targetIndex,
                    type: transition.transitionType,
                    labels,
                };

                switch (transition.transitionType) {
                    case Transition.EPSILON: {
                        break;
                    }

                    case Transition.RANGE: {
                        labels.push({ content: "Range Transition", class: "heading" });

                        break;
                    }

                    case Transition.RULE: {
                        labels.push({ content: "Rule Transition", class: "heading" });

                        break;
                    }

                    case Transition.PREDICATE: {
                        if (transition instanceof PredicateTransition) {
                            const predicateIndex = transition.predIndex;
                            labels.push({
                                content: `Predicate Transition (${predicateIndex})`,
                                class: "heading",
                            });

                            const predicateText = data.predicates[predicateIndex];
                            if (predicateText) {
                                labels.push({
                                    content: predicateText,
                                    class: "predicate",
                                });
                            }
                        }

                        break;
                    }

                    case Transition.ATOM: {
                        labels.push({ content: "Atom Transition", class: "heading" });

                        break;
                    }

                    case Transition.ACTION: {
                        if (transition instanceof ActionTransition) {
                            const index = transition.actionIndex === 0xFFFF ? -1 : transition.actionIndex;
                            if (isLexerRule) {
                                labels.push({ content: `Lexer Action (${index})`, class: "action" });
                            } else {
                                labels.push({ content: "Parser Action", class: "action" });
                            }
                        }

                        break;
                    }

                    case Transition.SET: {
                        labels.push({ content: "Set Transition", class: "heading" });
                        break;
                    }

                    case Transition.NOT_SET: {
                        labels.push({ content: "Not-Set Transition", class: "heading" });
                        break;
                    }

                    case Transition.WILDCARD: {
                        labels.push({ content: "Wildcard Transition", class: "heading" });
                        break;
                    }

                    case Transition.PRECEDENCE: {
                        if (transition instanceof PrecedencePredicateTransition) {
                            labels.push({
                                content: `Precedence Predicate (${transition.precedence})`,
                                class: "heading",
                            });
                        }
                        break;
                    }

                    default: {
                        break;
                    }
                }

                if (transition.transitionType !== Transition.PREDICATE) {
                    if (transition.isEpsilon) {
                        labels.push({ content: "ε" });
                    } else if (transition.label) {
                        if (isLexerRule) {
                            ATNGraphBuilder.intervalSetToStrings(transition.label).forEach((value) => {
                                labels.push({ content: value });
                            });
                        } else {
                            for (const label of transition.label.toArray()) {
                                labels.push({ content: vocabulary.getDisplayName(label) ?? "" });
                            }
                        }
                    } else {
                        labels.push({ content: "∀" });
                    }
                }

                links.push(link);

                let nextState: ATNState;
                if (transitsToRule && transition instanceof RuleTransition) {
                    nextState = transition.followState;
                    const returnIndex = ATNGraphBuilder.ensureATNNode(nextState.stateNumber, nextState, context);

                    const nodeLink: IATNLink = {
                        source: targetIndex,
                        target: returnIndex,
                        type: Transition.RULE,
                        labels: [{ content: "ε" }],
                    };
                    links.push(nodeLink);
                } else {
                    nextState = transition.target;
                }

                if (seenStates.has(nextState)) {
                    continue;
                }

                seenStates.add(nextState);
                pipeline.push(nextState);
            }
        }

        return {
            links,
            nodes,
        };
    }

    private static ensureATNNode(id: number, state: ATNState, context: IATNGraphBuildContext): number {
        let index = context.stateToIndex.get(id);
        if (index === undefined) {
            const transitions = state.transitions;

            index = context.nodes.length;
            context.stateToIndex.set(id, index);
            context.nodes.push({
                id,
                name: id.toString(),
                type: (state.constructor as typeof ATNState).stateType,
            });

            if (transitions.length === 1
                && (transitions[0].target.constructor as typeof ATNState).stateType === ATNState.RULE_START) {
                const marker = state.stateNumber * transitions[0].target.stateNumber;
                context.stateToIndex.set(marker, index + 1);

                context.nodes.push({
                    id: context.ruleNodeIndex--,
                    name: context.data.ruleNames[transitions[0].target.ruleIndex],
                    type: ATNState.INVALID_TYPE,
                });
            }
        }

        return index;
    }

    private static deserializeInterpreterData(snapshot: IInterpreterDataSnapshot): IDeserializedInterpreterData {
        return {
            ...AnalysisInterpreter.toInterpreterData(snapshot),
            predicates: snapshot.predicates,
        };
    }

    private static intervalSetToStrings(set: IntervalSet): string[] {
        const result: string[] = [];

        const characterRepresentation = (char: number): string => {
            if (char < 0) {
                return "EOF";
            }

            const printable = ATNGraphBuilder.printableChars ??= printableUnicodePoints({});
            if (printable.contains(char)) {
                return "'" + String.fromCodePoint(char) + "'";
            }

            const value = char.toString(16).toUpperCase();

            return value.length > 4 ? `\\u{${value}}` : "\\u" + value.padStart(4, "0");
        };

        for (const interval of set) {
            let entry = characterRepresentation(interval.start);
            if (interval.start !== interval.stop) {
                entry += " - " + characterRepresentation(interval.stop);
            }
            result.push(entry);
        }

        return result;
    }
}
