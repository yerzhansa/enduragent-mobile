import { SPORTS } from "@enduragent/domain";
import { StyleSheet, Text, View } from "react-native";

const styles = StyleSheet.create({
  screen: { alignItems: "center", flex: 1, justifyContent: "center" },
});

export function HomeScreen() {
  return (
    <View style={styles.screen}>
      <Text>Enduragent</Text>
      <Text>{SPORTS.join(", ")}</Text>
    </View>
  );
}
